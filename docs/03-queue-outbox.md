# BullMQ Queue / Job 설계 및 Transactional Outbox

## 1. Queue 구성

Provider별로 큐를 분리해 한 Provider 장애/Rate Limit이 다른 Provider를 막지 않게 한다.

| Queue               | Job name                                     | 용도                  |
| ------------------- | -------------------------------------------- | --------------------- |
| `delivery.email`    | `send`                                       | Resend 발송           |
| `delivery.slack`    | `send`                                       | Slack 발송            |
| `delivery.discord`  | `send`                                       | Discord 발송          |
| `delivery.telegram` | `send`                                       | Telegram 발송         |
| `webhook`           | `deliver`                                    | 고객 Webhook 전달     |
| `maintenance`       | `reconcile`, `outbox-sweep`, `schedule-scan` | 반복 작업(repeatable) |

(예약 발송은 구현됨: BullMQ `delay`가 아니라 Outbox 이벤트의 `availableAt`을 예약 시각으로 두어 DB에서 기다린다. 대량 발송은 Phase 5에서, 상위 `Batch` 아래에 수신자별 Message를 만든 뒤 동일 경로를 쓰는 방향으로 설계한다. 요청 트랜잭션에서 Delivery를 한꺼번에 만들지 않고 Worker가 청크로 펼친다.)

### Job payload (최소 정보만, 본문은 DB에서 로드)

```ts
type SendDeliveryJob = { deliveryId: string; organizationId: string };
type DeliverWebhookJob = { webhookEventId: string; organizationId: string };
```

- 이유: payload에 본문/자격 증명을 넣으면 Valkey에 민감 정보가 남고, 큐와 DB가 불일치할 수 있다. PG가 항상 진실 원천.
- `jobId = deliveryId:{attemptEpoch}` 형태로 동일 Delivery의 중복 등록을 방지한다 (BullMQ는 같은 jobId 재등록을 무시). 수동 재시도 시 epoch를 증가시킨다.

## 2. 재시도 / 백오프 / 동시성

- **재시도 책임은 한 곳**: BullMQ `attempts`/`backoff`를 쓰지 않고 **애플리케이션이 Delivery 상태(`RETRY_WAIT`, `nextAttemptAt`)로 관리**하는 안을 권장한다.
  - 이유: 재시도 이력을 PG(DeliveryAttempt)와 일치시키기 쉽고, 큐 유실 시에도 Reconciler가 `nextAttemptAt`으로 복구 가능.
  - 대안(BullMQ 내장 재시도)은 구현이 단순하지만 Valkey 유실 시 재시도 상태가 사라진다. → **변경 제안 아님, 구현 시 최종 확정할 항목으로 남김.**
- 백오프: 지수 + jitter. `delay = min(base * 2^(n-1), cap) * rand(0.5..1.0)`, 기본 base 5s, cap 15m, 최대 5회 (Channel별 설정 가능).
- 동시성: Queue별 Worker `concurrency` 환경 변수. Provider Rate Limit은 BullMQ `limiter({ max, duration })`를 큐 단위로 적용 (Slack webhook 등 채널별 한도는 후속 검토).
- Timeout: Provider 호출마다 `AbortSignal.timeout(10s)`. 초과 시 `TIMED_OUT` 시도로 기록, retryable 처리.
- Circuit Breaker: Provider 단위, 프로세스 내 메모리(연속 실패 N회 → open → half-open). 열려 있으면 호출 없이 `RETRY_WAIT`로 지연시킨다. 다중 Worker 간 공유는 필요해질 때 Valkey로 확장.

## 3. Worker 처리 흐름 (SendDeliveryJob)

```text
1. Delivery 조회 (organizationId 검증)
2. 조건부 UPDATE: QUEUED|RETRY_WAIT → SENDING (0행이면 종료)   ← DB 트랜잭션 짧게
3. DeliveryAttempt INSERT (STARTED)
4. (트랜잭션 밖) Channel 자격 증명 복호화 → Provider.send(timeout, idempotencyKey=deliveryId)
5. 결과에 따라 한 트랜잭션으로:
     성공   : Attempt SUCCEEDED, Delivery SENT, Message 상태 재계산, WebhookEvent+Outbox 생성
     일시실패: Attempt FAILED_RETRYABLE, Delivery RETRY_WAIT(nextAttemptAt), Outbox(재등록)
     영구실패/소진: Attempt FAILED_*, Delivery FAILED, Message 재계산, WebhookEvent 생성
```
외부 Provider 호출(4)은 DB 트랜잭션 밖에서만 실행한다.

## 4. Transactional Outbox

### 쓰기 (API)

```text
BEGIN
  IdempotencyKey 확인/삽입
  Message INSERT
  Delivery INSERT × N (PENDING)
  OutboxEvent INSERT × N  (type=DELIVERY_ENQUEUE, payload={deliveryId}, availableAt=scheduledAt ?? now)
COMMIT
```

### Dispatcher (Worker 내 루프)

```sql
-- 폴링 (예: 500ms~1s 간격, 배치 100)
SELECT id FROM outbox_event
 WHERE status = 'PENDING' AND available_at <= now()
 ORDER BY created_at
 LIMIT 100
 FOR UPDATE SKIP LOCKED;
```

1. 위 쿼리를 짧은 트랜잭션에서 실행해 행을 `PROCESSING`으로 표시(`lockedAt`, `lockedBy`).
2. 트랜잭션 밖에서 BullMQ `add`(jobId 고정, 예약이면 `delay`).
3. 성공 시 Outbox `PUBLISHED` + Delivery `PENDING → QUEUED`. 실패 시 `attempts++`, `availableAt` 백오프.
4. `PROCESSING`이 `lockedAt` 기준 N분 지나면 다시 `PENDING`으로 복구 (Dispatcher 크래시 대비).

`jobId` 고정 덕분에 2~3 사이에서 죽어 재처리해도 큐에 중복 잡이 생기지 않는다 (at-least-once + 멱등 등록).

### 정리

- `PUBLISHED` 이벤트는 7일 후 삭제하는 maintenance 잡.

## 5. 복구 전략 (Reconciler, 1분 주기 repeatable)

| 상황                       | 감지                                                 | 조치                                                                |
| -------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------- |
| Valkey 유실/잡 소실        | `QUEUED`인데 `updatedAt`이 오래됨 && 큐에 jobId 없음 | Outbox 재생성 → 재등록                                              |
| Worker 크래시 중 `SENDING` | `SENDING` && `lockedAt` 타임아웃                     | `RETRY_WAIT`로 복귀 + Attempt를 `TIMED_OUT` 처리 (중복 가능성 로그) |
| 예약 시각 도래             | `PENDING` && `scheduledAt <= now` && Outbox 없음     | Outbox 생성                                                         |
| RETRY_WAIT 방치            | `nextAttemptAt <= now` && 큐에 없음                  | 재등록                                                              |

## 6. Idempotency (API)

- 헤더 `Idempotency-Key` (선택). `(projectId, key)` 유니크, `requestHash` 저장.
- 같은 키 + 같은 해시 → 저장된 응답 재반환. 같은 키 + 다른 해시 → `409 IDEMPOTENCY_KEY_REUSED`.
- 처리 중 동일 키 동시 요청은 유니크 제약으로 직렬화, 24h TTL 후 삭제.
