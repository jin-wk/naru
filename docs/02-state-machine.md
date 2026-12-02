# Message / Delivery 상태 전이

## Delivery (실제 발송 단위, 상태의 원천)

```text
            ┌──────────── (scheduledAt 미래) ───────────┐
            ▼                                            │
 PENDING ──────► QUEUED ──► SENDING ──► SENT ──► (DELIVERED, 선택)
    │              │           │  │
    │              │           │  └─ 일시 실패 ─► RETRY_WAIT ──► QUEUED
    │              │           └──── 영구 실패/재시도 소진 ─► FAILED ──(수동 retry)──► QUEUED
    └──────────────┴─────────── 사용자 취소 ──► CANCELED
```

| 상태       | 의미                                 | 진입 조건                                                 |
| ---------- | ------------------------------------ | --------------------------------------------------------- |
| PENDING    | API가 저장 완료, 아직 큐에 안 올라감 | Message 생성 트랜잭션                                     |
| QUEUED     | Dispatcher가 BullMQ에 등록           | Outbox 처리 성공                                          |
| SENDING    | Worker가 잡을 잡고 Provider 호출 중  | Worker가 `QUEUED/RETRY_WAIT → SENDING` 조건부 UPDATE 성공 |
| SENT       | Provider가 수락                      | Provider 성공 응답                                        |
| DELIVERED  | (지원 Provider만) 수신 확인          | Provider 웹훅/콜백. 초기엔 미구현, enum만 유지            |
| RETRY_WAIT | 일시 실패, 다음 시도 대기            | retryable 에러 && attempts < max                          |
| FAILED     | 최종 실패                            | non-retryable 에러 또는 재시도 소진                       |
| CANCELED   | 발송 전 취소                         | PENDING/QUEUED/RETRY_WAIT에서만 가능                      |

### 규칙

1. **전이는 조건부 UPDATE**로만 수행한다: `UPDATE delivery SET status='SENDING' WHERE id=? AND status IN ('QUEUED','RETRY_WAIT')`. 영향 행이 0이면 다른 워커가 처리 중이거나 이미 종료된 것이므로 잡을 무시한다 (중복 잡 방어).
2. 허용 전이 표는 `packages/shared`의 `canTransition(from, to)` 한 곳에 둔다. API/Worker 모두 사용.
3. `SENT`, `FAILED`, `CANCELED`, `DELIVERED`는 종단 상태. 단, `FAILED → QUEUED`는 **수동 재시도(retry API)** 한정 허용이며 새 DeliveryAttempt 번호로 이어진다 (이력 덮어쓰기 금지).
4. `SENDING`에서 Worker가 죽으면 Reconciler가 `lockedAt`/`updatedAt` 타임아웃 기준으로 `RETRY_WAIT`로 되돌린다. **주의**: 이 경우 Provider에는 이미 전송됐을 수 있어 중복 가능성이 있다 (at-least-once). Provider idempotency key(`deliveryId`)를 지원하는 곳에서는 함께 전달한다.

## Message (사용자 요청 단위, Delivery의 집계 상태)

Message 상태는 **Delivery들로부터 파생**한다 (별도로 갱신 경쟁을 만들지 않기 위해 Delivery 전이 트랜잭션 안에서 재계산).

| Message 상태     | 조건                                                                    |
| ---------------- | ----------------------------------------------------------------------- |
| PENDING          | 모든 Delivery가 PENDING/QUEUED/SENDING/RETRY_WAIT 중 하나이고 SENT 없음 |
| PROCESSING       | 일부는 종단, 일부는 진행 중                                             |
| COMPLETED        | 모든 Delivery가 SENT/DELIVERED                                          |
| PARTIALLY_FAILED | 종단 상태이며 SENT와 FAILED가 혼재                                      |
| FAILED           | 모든 Delivery가 FAILED                                                  |
| CANCELED         | 모든 Delivery가 CANCELED                                                |

## DeliveryAttempt

- 시도마다 1행 INSERT (`attemptNumber` 증가), 절대 UPDATE로 덮어쓰지 않음. 단 시작 시 `STARTED`로 생성하고 종료 시 결과 필드(`status`, `finishedAt`, `errorCode`, `providerMessageId`)를 채우는 1회 UPDATE는 허용한다 (`(deliveryId, attemptNumber)` 유니크).
- 상태: `STARTED | SUCCEEDED | FAILED_RETRYABLE | FAILED_PERMANENT | TIMED_OUT`.
