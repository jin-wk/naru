# 큐와 Transactional Outbox

## 큐

Provider마다 큐를 나눠서, 한 서비스가 느려지거나 한도에 걸려도 다른 발송은 계속되게 했습니다.

| 큐 | 용도 |
|---|---|
| `delivery.email` | Resend, SMTP |
| `delivery.slack` | Slack |
| `delivery.discord` | Discord |
| `delivery.telegram` | Telegram |
| `webhook` | 고객 Webhook 전달 |

작업에는 식별자만 담습니다.

```ts
{ deliveryId: string; organizationId: string }
```

본문과 인증 정보를 넣지 않으므로 Valkey에 민감한 정보가 남지 않고, 큐와 DB의 내용이 어긋날 일도 없습니다.

작업 ID는 `{deliveryId}-{queueEpoch}-{attemptCount}`입니다. BullMQ는 같은 ID를 다시 넣으면 무시하므로 같은 시도가 두 번 등록되지 않습니다. `queueEpoch`는 수동 재시도할 때 올립니다.

## Outbox

### 저장 (API)

```text
BEGIN
  Idempotency-Key 선점
  월 발송 상한 확인과 증가
  Message 저장
  Delivery 저장
  Outbox 이벤트 저장 (availableAt = 예약 시각 또는 지금)
COMMIT
```

### 큐 등록 (Worker의 Dispatcher)

500ms마다 처리할 이벤트를 50개씩 가져옵니다.

```sql
SELECT id FROM outbox_event
 WHERE status = 'PENDING' AND available_at <= now
 ORDER BY created_at
 LIMIT 50
 FOR UPDATE SKIP LOCKED
```

1. 짧은 트랜잭션에서 가져와 `PROCESSING`으로 표시합니다. `SKIP LOCKED` 덕분에 Worker가 여러 대여도 같은 이벤트를 가져가지 않습니다.
2. 트랜잭션 밖에서 큐에 넣습니다.
3. 성공하면 `PUBLISHED`로 바꿉니다. 실패하면 간격을 늘려 다시 시도하고, 10번 실패하면 `FAILED`로 둡니다.
4. `PROCESSING`인 채로 2분이 지나면 `PENDING`으로 되돌립니다.

2와 3 사이에서 죽으면 같은 이벤트를 다시 처리하지만, 작업 ID가 같아서 중복 등록되지 않습니다.

이벤트 종류는 발송 등록, Webhook 전달, 대량 발송 펼치기 세 가지입니다.

### 예약 발송

BullMQ의 지연 작업을 쓰지 않고, Outbox 이벤트의 `availableAt`을 예약 시각으로 둡니다. 대기가 DB에 있으므로 Valkey가 비워져도 예약이 남습니다.

## 재시도

BullMQ의 재시도 기능은 끄고(`attempts: 1`), DB 상태로 관리합니다. 실패하면 `RETRY_WAIT`로 바꾸고 다음 시각의 Outbox 이벤트를 만듭니다. 시도 이력과 맞추기 쉽고, 큐가 사라져도 재시도 예정이 남기 때문입니다.

- 간격: 5초부터 두 배씩, 최대 15분. 한꺼번에 몰리지 않도록 50~100% 사이에서 무작위로 정합니다.
- 서비스가 `Retry-After`를 보내면 그보다 일찍 재시도하지 않습니다.
- 횟수: 채널의 `maxAttempts` (기본 5)

## 발송 제어

- 발송 한도: Provider 큐마다 초당 한도(BullMQ limiter). Email 2, Slack 10, Discord 10, Telegram 25
- 동시성: 큐마다 5 (`DELIVERY_CONCURRENCY`)
- Timeout: 호출마다 10초
- Circuit Breaker: 채널 단위. 연속 5번 실패하면 30초 차단합니다. 상태는 Worker 메모리에 있습니다.

## 복구 (Reconciler)

Worker 안에서 15초마다 실행합니다. BullMQ의 반복 작업으로 만들면 그 일정이 Valkey에 저장되어, Valkey가 비워질 때 복구 작업도 같이 사라지기 때문입니다.

| 상황 | 감지 | 조치 |
|---|---|---|
| 발송 중 Worker가 죽음 | `SENDING`인 채로 60초 경과 | `WORKER_LOST` 기록 후 재시도 |
| 큐에서 작업이 사라짐 | `PENDING`·`QUEUED`·`RETRY_WAIT`인데 60초 넘게 변화가 없고, 큐와 Outbox 어디에도 없음 | 다시 등록 |
| Webhook 전달이 멈춤 | 위와 같은 기준 | 회수 또는 재등록 |

보낸 지 7일이 지난 Outbox 이벤트와 만료된 Idempotency-Key도 여기서 지웁니다.

## Idempotency

- `Idempotency-Key` 헤더(선택). 프로젝트 안에서 유일합니다.
- 같은 키에 같은 내용이면 처음 응답을 돌려주고, 내용이 다르면 `409`를 냅니다.
- 동시에 들어온 요청은 유니크 제약 때문에 하나만 저장됩니다.
- 24시간 동안 유지합니다.
