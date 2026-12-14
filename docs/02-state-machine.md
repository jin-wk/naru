# Message / Delivery 상태

Message는 사용자의 요청 하나이고, Delivery는 채널 하나로 보내는 단위입니다. Message 하나에 Delivery가 여러 개 있을 수 있습니다.

## Delivery

```text
PENDING ──► QUEUED ──► SENDING ──► SENT ──► (DELIVERED)
                          │
                          ├─ 일시 실패 ──► RETRY_WAIT ──► QUEUED
                          └─ 영구 실패 · 재시도 소진 ──► FAILED ──(수동 재시도)──► PENDING

PENDING · QUEUED ──(예약 시각 전 취소)──► CANCELED
```

| 상태 | 의미 |
|---|---|
| PENDING | 저장했고 아직 큐에 넣지 않음. 예약 발송은 시각이 될 때까지 이 상태 |
| QUEUED | 큐에 등록됨 |
| SENDING | Worker가 외부 서비스를 호출하는 중 |
| SENT | 외부 서비스가 발송 요청을 수락함 |
| DELIVERED | 수신 확인. 상태 값만 있고 아직 사용하지 않음 |
| RETRY_WAIT | 일시 실패해서 다음 시도를 기다림 |
| FAILED | 최종 실패. 채널이 꺼졌거나 삭제된 경우도 포함 |
| CANCELED | 발송 전에 취소 |

허용하는 전이는 `packages/shared/src/status.ts`에 정리했고 단위 테스트로 확인합니다. 실행 중에는 이 표를 호출하지 않고, 아래의 조건부 UPDATE가 잘못된 전이를 막습니다.

### 중복 발송을 막는 방법

상태는 조건을 건 UPDATE로만 바꿉니다.

```sql
UPDATE delivery SET status = 'SENDING', attempt_count = attempt_count + 1
 WHERE id = ? AND status IN ('PENDING', 'QUEUED', 'RETRY_WAIT')
   -- 재시도 대기 시간과 예약 시각이 지났는지도 확인
```

바뀐 행이 0개면 다른 Worker가 가져갔거나 이미 끝난 것이므로 아무것도 하지 않습니다. `PENDING`을 포함하는 이유는, Dispatcher가 `QUEUED`로 바꾸기 전에 Worker가 먼저 작업을 받을 수 있기 때문입니다.

결과를 저장할 때도 "여전히 `SENDING`이고 시도 횟수가 같은 경우"에만 반영합니다. 그 사이 Reconciler가 회수했다면 늦게 도착한 결과는 버립니다.

### Worker가 발송 중에 죽으면

`SENDING`인 채로 60초(`SENDING_STALE_MS`)가 지나면 Reconciler가 `WORKER_LOST`로 기록하고 재시도합니다. 외부 서비스에는 이미 전달됐을 수 있어서 중복 발송이 될 수 있습니다. 중복 방지 키를 받는 서비스(Resend)에는 `deliveryId`를 함께 보냅니다.

## Message

Message의 상태는 Delivery들의 상태로 계산합니다. Delivery 상태를 바꾸는 트랜잭션 안에서 Message 행을 잠그고 다시 계산합니다.

| 상태 | 조건 |
|---|---|
| PENDING | 모든 Delivery가 진행 중 |
| PROCESSING | 일부는 끝났고 일부는 진행 중 |
| COMPLETED | 모두 끝났고, 성공이 있으며 실패는 없음 |
| PARTIALLY_FAILED | 모두 끝났고, 성공과 실패가 섞임 |
| FAILED | 모두 끝났고, 실패가 있으며 성공은 없음 |
| CANCELED | 모두 취소 |

## DeliveryAttempt

시도할 때마다 한 행을 만들고(`STARTED`), 끝나면 결과를 한 번 채웁니다. 이전 시도의 기록은 바꾸지 않습니다.

결과: `SUCCEEDED`, `FAILED_RETRYABLE`, `FAILED_PERMANENT`, `TIMED_OUT`
