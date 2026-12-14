# 구현 노트

기능별로 어떻게 동작하는지, 무엇을 확인했고 어떤 한계가 있는지 적은 기록입니다.
소개와 실행 방법은 [README](../README.md), 구조는 [아키텍처](01-architecture.md)에 있습니다.

## 인증과 엔드포인트

| 영역 | 내용 |
|---|---|
| 인증 | 대시보드: Clerk JWT, 첫 로그인 시 개인 Organization 자동 생성(동시 요청에도 1개만 생성). 팀 조직은 Clerk Organizations를 씀([조직과 멤버](#조직과-멤버)). SDK: API Key (`nr_live_<prefix>_<secret>`) |
| API Key | 원문은 발급 시 한 번만 반환, DB에는 prefix와 SHA-256만 저장, `timingSafeEqual` 비교, 폐기·만료 |
| 채널 | Email/Slack/Discord/Telegram, 자격 증명은 AES-256-GCM 암호화 저장(`keyVersion`) |
| 발송 | `POST /v1/messages`는 한 트랜잭션에 Message·Delivery·OutboxEvent를 저장하고 202 반환 |
| Worker | Outbox Dispatcher(`FOR UPDATE SKIP LOCKED`) → Provider별 BullMQ 큐 → 조건부 UPDATE에 성공한 Worker만 발송 → 시도마다 DeliveryAttempt 기록 → Message 상태 자동 집계 |
| 검증 | Nest 12 내장 Standard Schema 파이프 + zod, 에러는 `{ error: { code, message, details, requestId } }`로 통일 |

주요 엔드포인트

| 인증 | 엔드포인트 |
|---|---|
| Clerk | `GET /v1/me`, `PATCH /v1/organization`, `POST·GET /v1/projects`, `PATCH·DELETE /v1/projects/:id`, `POST·GET·DELETE /v1/projects/:id/api-keys`, `POST·GET /v1/channels`, `PATCH·DELETE /v1/channels/:id`, `/v1/projects/:projectId/messages`(발송·조회·재시도·예약 취소), `/v1/templates`, `GET /v1/analytics/usage`, `GET /v1/analytics/quota`, `/v1/webhooks`, `/v1/projects/:projectId/batches`, `/v1/projects/:projectId/campaigns` |
| API Key | `POST /v1/messages`, `GET /v1/messages`(커서 페이지네이션), `GET /v1/messages/:id`(시도 이력 포함), `POST /v1/messages/:id/retry`, `POST /v1/messages/:id/cancel`, `/v1/batches`(대량 발송), `GET /v1/usage` |

## 기본 발송 검증

Provider 대신 로컬 HTTP sink(`tests/e2e/support/sink.ts`)를 사용해 처음부터 끝까지의 동작을 확인했습니다. Clerk 토큰은 브라우저 로그인이 필요해서, E2E 서버(`tests/e2e/support/api-server.ts`)는 Clerk 가드만 헤더 기반 가짜 가드로 바꾸고 나머지(API Key 가드, 검증, 예외 필터, 서비스, DB, Worker)는 실제 코드를 사용합니다.

| 시나리오 | 결과 |
|---|---|
| Slack + Discord 모두 성공 | Delivery 2건 `SENT`, Message `COMPLETED` |
| Provider 400 | `FAILED_PERMANENT`, Message `FAILED` |
| 한쪽만 500 | 실패한 쪽만 재시도 대상(`FAILED_RETRYABLE`) |
| 429 + Retry-After | `FAILED_RETRYABLE` |
| 응답 지연 | 10초에서 중단, `TIMED_OUT` |
| 이미 `SENT`인 Delivery의 작업을 강제로 다시 등록 | 발송 없음(sink 요청 수 불변), 시도 이력 1건 유지 |
| Dispatcher가 `PROCESSING` 상태로 죽은 이벤트 | 자동 복구 후 `PUBLISHED`, 중복 발송 없음 |
| Outbox 발행 실패 | 시도 횟수 증가와 지수 백오프, `lastError` 기록 |
| 타 조직의 키·채널·메시지 접근 | 404 / 422로 차단 |
| 5건 동시 첫 로그인 | 조직 1개만 생성 |
| 멤버가 채널·API Key·프로젝트 변경 | 403 |
| 다른 팀 조직이 활성, 또는 팀에서 나간 뒤 | 그 조직의 프로젝트는 404 |

단위 테스트(`pnpm test`, 85건)는 암호화, 상태 전이, 어댑터의 요청 형식과 실패 분류, 재시도 간격, 요청 해시, Circuit Breaker, Webhook 서명과 SSRF 방어, 일정 계산, SDK를 확인합니다.

실제 서버 발송은 Email(Resend, SMTP)과 Slack만 확인했습니다. Discord와 Telegram은 로컬 서버로 요청 형식과 실패 분류만 확인했습니다. E2E는 Clerk 가드를 가짜로 바꿔 실행하므로 실제 Clerk 토큰 검증은 거치지 않습니다. 팀 조직의 관리자와 멤버 화면은 실제 Clerk 로그인으로 따로 확인했습니다.

## 재시도, 복구, 발송 제어

| 영역 | 내용 |
|---|---|
| 재시도 | 재시도 가능한 실패는 `RETRY_WAIT`로 두고 다음 시각을 PostgreSQL(Outbox `availableAt`)에 예약. 지수 백오프 + jitter(5초부터 최대 15분), `Retry-After`만큼 대기, 총 시도 횟수는 채널의 `maxAttempts`(기본 5) |
| Reconciler | `SENDING`에 멈춘 Delivery 회수(`WORKER_LOST`), 큐에서 사라진 작업 재등록, 발행 후 7일 지난 Outbox 정리. Valkey 유실에 영향받지 않도록 BullMQ 반복 작업이 아닌 Worker 내부 루프로 실행 |
| 동시 처리 충돌 방지 | 결과 기록과 복구는 모두 조건부 UPDATE. 회수된 시도의 늦은 결과는 덮어쓰지 않음 |
| Idempotency | `POST /v1/messages`의 `Idempotency-Key` 헤더(선택). 키·응답을 메시지와 같은 트랜잭션에 저장해 24시간 동안 처음 응답을 재반환. 다른 본문에 재사용하면 409 `IDEMPOTENCY_KEY_REUSED`. 성공한 요청만 기억하므로 4xx·5xx 뒤에는 같은 키로 다시 시도 가능 |
| 수동 재시도 | `POST /v1/messages/:id/retry`. 최종 실패한 Delivery만 다시 발송(삭제·비활성 채널 제외), 시도 번호는 이어지고 재시도 횟수는 처음부터 다시 셈. 대상이 없으면 409 |
| Rate Limit | Provider 큐별 초당 발송 한도(BullMQ limiter). 기본 Email 2, Slack 10, Discord 10, Telegram 25이며 환경 변수로 변경. 모든 Worker가 합산해서 지킴 |
| Circuit Breaker | **채널별**. 재시도 가능한 실패가 5회 연속이면 30초 차단한 뒤 1건만 시험 발송. 4xx 영구 실패와 429는 장애로 세지 않음. 차단 중인 작업은 시도 횟수를 늘리지 않고 BullMQ에서 지연(반복해서 막히면 간격을 두 배씩, 최대 5분) |

발송 제어의 한계:

- Rate Limit은 모든 고객이 공유하는 Provider별 한도입니다. 채널·수신자별 한도(예: Slack 웹훅 채널당 초당 1건)는 429의 `Retry-After`에 맡깁니다.
- Circuit Breaker 상태는 Worker 프로세스 메모리에 있어 Worker끼리 공유하지 않고, 재시작하면 초기화됩니다. 단위를 Provider가 아닌 채널로 둔 것은 한 고객의 고장 난 웹훅이 다른 고객의 발송을 막지 않게 하기 위해서입니다.
- 지연된 작업도 다시 꺼낼 때 큐의 발송 한도를 소비합니다. 계속 실패하는 채널에 작업이 많이 쌓이면 같은 Provider의 다른 발송이 느려질 수 있습니다.
- 계속 실패하는 채널의 Delivery는 시험 발송 때만 시도 횟수가 늘어나므로, 쌓인 작업이 많을수록 `FAILED`가 되기까지 오래 걸립니다.
- 차단 중인 Delivery는 API에서 `QUEUED`(또는 `RETRY_WAIT`)로 보입니다.

### 고객 Webhook

프로젝트에 URL을 등록하면 발송 결과를 `POST`로 알립니다. 대시보드(Clerk) 인증을 사용합니다.

| 엔드포인트 | 설명 |
|---|---|
| `POST /v1/webhooks` | 등록(`projectId`, `url`, `events`). 서명 secret은 이 응답에서만 반환 |
| `GET /v1/webhooks?projectId=` | 목록 |
| `PATCH /v1/webhooks/:id` | 수정(서명 secret 유지) |
| `DELETE /v1/webhooks/:id` | 삭제(soft delete, 이력 유지) |
| `GET /v1/webhooks/:id/events` | 전달 이력(커서 페이지네이션) |
| `POST /v1/webhooks/events/:eventId/redeliver` | 최종 실패한 이벤트 재전송 |

- 이벤트는 `delivery.sent`, `delivery.failed`(최종 실패만), `campaign.failed`이며 본문과 수신자는 담지 않습니다. 형식: `{ id, type, createdAt, data }`
  - `delivery.*`의 `data`: `{ messageId, deliveryId, channelId, channelType, attemptCount, errorCode }`
  - `campaign.failed`의 `data`: `{ campaignId, campaignName, runId, occurrenceAt, status, reason }`. 실행이 아무것도 보내지 못한 경우(`FAILED`, `SKIPPED`)에 실행마다 한 번 보냅니다.
- Delivery 상태 전이와 같은 트랜잭션에서 이벤트와 Outbox를 기록하고, 별도의 `webhook` 큐에서 전달합니다.
- 2xx만 성공입니다. 10초 타임아웃, 총 8회, 30초부터 두 배씩(최대 32분) 재시도합니다. 리다이렉트는 따라가지 않습니다.
- 전달은 at-least-once이고 순서를 보장하지 않습니다. 수신 측은 `id`로 중복을 걸러야 합니다.
- **SSRF 방어**: https만 허용하고, 연결 직전의 DNS 조회에서 모든 주소를 검사해 내부망·루프백·링크 로컬이면 접속하지 않습니다. 로컬에서 `http://localhost`로 받으려면 `ALLOW_PRIVATE_WEBHOOK_ENDPOINTS=true`를 설정합니다.

서명 검증(수신 서버):

```ts
const timestamp = req.headers['x-naru-timestamp'];
const signature = req.headers['x-naru-signature'];
const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
const valid =
  Math.abs(Date.now() / 1000 - Number(timestamp)) < 300 &&
  signature.length === expected.length &&
  timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
```

한계: 시도별 이력 테이블 없이 마지막 상태 코드와 오류만 남깁니다. `webhook` 큐를 모든 고객이 공유하므로 느린 수신 서버가 다른 고객의 알림을 늦출 수 있습니다. 계속 실패하는 엔드포인트의 자동 비활성화와 secret 교체는 아직 없습니다.

발송은 at-least-once입니다. Worker가 Provider에 전달한 직후 결과를 저장하기 전에 죽으면 재시도가 중복 발송이 될 수 있습니다. Email(Resend)은 `Idempotency-Key`로 막지만 Slack, Discord, Telegram은 막을 수 없습니다.

### 장애 주입 검증

`pnpm e2e`(빌드 포함)로 재현합니다. 전용 DB(`naru_e2e`)와 Valkey DB 1을 쓰며 준비 방법은 `tests/e2e/run.ts` 상단에 있습니다.

| 시나리오 | 결과 |
|---|---|
| 두 번 500 후 성공 | 3번째 시도에 `COMPLETED` |
| 계속 500 | 정확히 5회 시도 후 `FAILED` |
| 400 | 재시도 없이 `FAILED` |
| 429 + `Retry-After: 2` | 2초 이후에 재시도 |
| 발송 중 Worker `SIGKILL` | `WORKER_LOST` 기록 후 재시도해 `COMPLETED` |
| `QUEUED` 상태에서 Valkey 비우기 | 재등록 후 `COMPLETED`, 각 1회 발송 |
| `RETRY_WAIT` 상태에서 Valkey 비우기 | 예약대로 이어져 최종 상태에 도달 |
| 큐에서 대기 중인 작업 / 실패 상태로 남은 작업 | 중복 등록하지 않음 / 제거 후 재등록 |
| 같은 `Idempotency-Key`로 동시에 10번 요청 | 메시지 1건, 발송 1회 |
| 같은 키: 다른 본문 / 만료 후 / 다른 프로젝트 | 409 / 새 메시지 / 독립적으로 처리 |
| 5회 실패 후 수동 재시도 | 6번째 시도에 성공, 이전 이력 불변 |
| 수동 재시도 동시 2건 | 한 건만 적용(202, 409), 추가 5회 |
| 부분 실패 메시지 재시도 | 실패한 Delivery만 재발송 |
| 3회 연속 실패(차단 임계값을 3으로 설정) | 차단 중 해당 채널 요청 0건, 시도 횟수 불변, 다른 채널은 정상 발송 |
| 차단 시간 경과 | 시험 발송 성공 시 쌓인 작업까지 `COMPLETED` / 실패 시 다시 차단 |
| Worker 2대, Discord 한도 초당 2건에 8건 | 발송에 약 3초(합산 한도 준수) |
| Webhook: 성공·최종 실패 알림 | 서명 검증 통과, 구독한 이벤트만 수신, 자동 재시도 중에는 미발송 |
| Webhook 수신 서버 장애 | 재시도 후 성공 / 소진 시 `FAILED`, 재전송 동시 2건 중 1건만 적용 |
| Webhook 전달 중 Worker `SIGKILL`, 대기 중 Valkey 비우기 | 회수·재등록 후 `DELIVERED` |
| 삭제한 엔드포인트 / 다른 조직 | 대기 이벤트 폐기 / 404 |
| 리다이렉트, 내부 주소 URL | 따라가지 않음 / 전송 시 차단, 등록 시 400 |

## 대시보드

| 영역 | 내용 |
|---|---|
| 웹 | React 19 + TanStack Router/Query + Tailwind CSS 4, Pretendard(직접 호스팅). 로그인 전 소개 화면, 다크 테마 사이드바 대시보드, 개요 지표와 차트, 생성·수정은 가운데에 뜨는 창, 조직 전환(Clerk 화면은 한국어), 멤버에게는 관리자 전용 버튼 숨김, 채널별 전달 경로 표시, 좁은 화면 대응 |
| 프로젝트 | 생성·목록·수정·삭제 |
| API Key | 발급(원문은 한 번만 표시)·목록·폐기 |
| 채널 | 타입별 입력 폼, 수정, 자격 증명 교체, 사용 중지, 삭제 |
| 채널 API | `PATCH /v1/channels/:id`, `DELETE /v1/channels/:id`(soft delete, 이름 재사용 가능). 중지·삭제한 채널의 대기 중 Delivery는 보내지 않고 `FAILED`(`CHANNEL_DISABLED`) 처리 |
| 메시지 | 채널을 골라 발송(중복 제출은 `Idempotency-Key`로 방지), 이력(커서 페이지네이션), Delivery·시도 타임라인, 실패 건 재시도. 처리 중이면 2초마다 갱신 |
| 메시지 API | `/v1/projects/:projectId/messages`(발송·목록·상세·재시도·예약 취소). Clerk 인증과 프로젝트 소유 확인을 쓰며 브라우저에 API Key를 두지 않음 |
| 템플릿 | `/v1/templates` 생성·목록·수정·삭제. `{{name}}` 치환(한 번만, 이스케이프 없음), 변수가 빠지면 422. 발송에 `templateId`·`variables`를 쓰며 메시지에는 치환된 본문을 저장 |
| 개요·통계 | `GET /v1/analytics/usage`(24시간·7일·30일): 접수 수, 전달 성공률, 실패, 진행 중, 시도 p95, 시간대별 추이, 채널 상태, 최근 실패. Postgres 집계 |
| 목록 필터 | 상태, 채널, 검색어(ID·제목·본문·받는 사람) |
| Webhook 화면 | 받을 주소 등록(서명 secret은 한 번만 표시)·수정(secret 유지)·삭제, 전달 이력, 실패한 이벤트 재전송, 서명 검증 예제. 테스트 전송은 아직 없음 |

## 조직과 멤버

초대, 수락, 내보내기, 관리자 지정, 조직 전환은 Clerk Organizations가 처리합니다. Clerk 대시보드에서 Organizations를 켜고 개인 계정을 허용해야 합니다. 끄면 개인 조직의 데이터에 들어갈 수 없습니다.

| 역할 | 할 수 있는 일 |
| --- | --- |
| `ADMIN` | 채널, API Key, Webhook, 프로젝트, 조직 설정과 아래 전부 |
| `MEMBER` | 조회, 발송, 템플릿, 캠페인 |

- 팀 조직의 역할은 Clerk의 `admin`, `member`를 그대로 따릅니다. 개인 조직의 본인은 `ADMIN`입니다.
- 요청의 조직은 세션 토큰의 활성 조직입니다. 없으면 개인 조직입니다.
- 역할 검사는 `RolesGuard`가 합니다. `@MinRole`이 없으면 `GET`은 `MEMBER`, 나머지는 `ADMIN`이 필요합니다.
- 팀 조직은 새로 만들어지며 개인 조직의 프로젝트는 옮겨지지 않습니다.
- Clerk에서 내보낸 사람은 토큰에 조직이 없어 접근할 수 없습니다. Naru의 멤버 행은 남습니다.
- 월 발송 상한은 조직마다 따로입니다.

## 예약 발송

`POST /v1/messages`에 `scheduledAt`(ISO 8601, 시간대 포함)을 넣으면 그 시각에 보냅니다.

```json
{ "text": "점검 안내", "scheduledAt": "2026-12-08T09:00:00+09:00", "targets": [{ "channelId": "..." }] }
```

| 항목 | 내용 |
|---|---|
| 대기 방식 | 별도 스케줄러 없이 Outbox 이벤트의 `availableAt`을 예약 시각으로 설정. 대기가 DB에 있어 Valkey를 비워도 예약이 남음 |
| 범위 | 미래이고 30일 이내. 지난 시각은 즉시 발송으로 바꾸지 않고 400. 시각 검사는 Idempotency 재생 뒤에 해서, 시각이 지난 뒤 같은 키로 다시 보내도 처음 응답을 반환 |
| 조기 발송 방지 | Worker가 작업을 꺼낼 때도 예약 시각을 확인해 일찍 들어온 작업은 건너뜀. 같은 jobId의 완료 기록이 남아 있으면 예약 시각의 등록이 무시되므로, Reconciler가 다시 등록(기본 설정에서 최대 약 75초 늦게 발송) |
| 취소 | `POST /v1/messages/:id/cancel`(대시보드는 `/v1/projects/:projectId/messages/:id/cancel`). 예약 시각 전에만 가능. 남은 Outbox 이벤트를 지우고 Delivery와 메시지를 `CANCELED`로 변경. 그 밖에는 409 |
| 상태 | 별도 상태 없이 `PENDING`과 `scheduledAt`으로 판단. 목록 필터는 `state=scheduled`, 통계는 `scheduled`로 따로 세고 진행 중에서 제외 |
| 화면 | 보내기 패널의 "나중에 보내기", 목록의 예약됨 표시와 예약 필터, 상세의 예약 시각과 예약 취소. 예약 중에는 2초 대신 예약 시각까지(최대 1분) 기다렸다 다시 조회 |

- 본문은 접수 시점의 스냅샷이라, 예약 뒤에 템플릿을 고쳐도 보낼 내용은 바뀌지 않습니다.
- 예약 시각 전에 채널을 끄거나 지우면 그 Delivery는 `CHANNEL_DISABLED`로 실패합니다.
- 통계는 접수 시각 기준이라, 예약 메시지는 접수한 시점의 통계에 포함됩니다.
- Reconciler는 예약을 기다리는 Delivery를 후보에서 뺍니다. 빼지 않으면 갱신되지 않는 예약 건이 매번 앞자리 100개를 차지해, 실제로 유실된 발송을 찾지 못합니다. E2E에서 먼 예약 150건과 유실 1건으로 확인했고, 이 조건을 빼면 테스트가 실패합니다.

| 장애 주입 시나리오 | 결과 |
|---|---|
| 예약 시각 전에 Valkey 비우기 | 시각 전에는 발송 없음, 시각 뒤 한 번만 발송 |
| 예약 시각 전에 같은 jobId의 작업을 큐에 직접 넣기 | 시각 전에는 건너뜀, 시각 뒤 한 번만 발송 |
| 지난 시각, 31일 뒤, 잘못된 형식 | 400 |
| 취소 | `CANCELED`, Outbox 이벤트 삭제, 재취소와 이미 보낸 메시지는 409 |
| 먼 예약 150건 + 유실된 발송 1건 | 유실 건 재등록 후 발송, 통계에서 예약 150건 |

## API 요청 한도

API Key로 호출하는 `/v1/messages` 계열에 요청 한도를 둡니다. 한도를 넘으면 `429`와 `Retry-After`를 돌려줍니다.

```http
HTTP/1.1 429 Too Many Requests
retry-after: 1
x-ratelimit-limit: 40
x-ratelimit-remaining: 0

{ "error": { "code": "RATE_LIMITED", "message": "Too many requests. ...", "details": { "retryAfterSeconds": 1 }, "requestId": "..." } }
```

| 항목 | 내용 |
|---|---|
| 단위 | API Key별. 읽기(GET)와 쓰기(POST 등)는 따로 셈 |
| 방식 | Valkey의 토큰 버킷(Lua 스크립트 한 번 호출). 시각은 Valkey의 `TIME`을 사용해 API 서버가 여러 대여도 기준이 같음 |
| 설정 | `API_RATE_LIMIT_WRITE_PER_SEC`(기본 20), `API_RATE_LIMIT_READ_PER_SEC`(기본 100), `API_RATE_LIMIT_BURST_SECONDS`(기본 2, 버킷 크기 = 초당 한도 × 이 값). 기본값은 추정치라 실제 트래픽에 맞춰 조정 필요 |
| 응답 헤더 | `x-ratelimit-limit`(버킷 크기), `x-ratelimit-remaining`, 거절될 때 `retry-after`(정수 초, 올림, 최소 1) |
| 순서 | 인증 → 한도 → 본문 검증 → 저장. 거절된 요청은 아무것도 저장하지 않고 Idempotency 기록에도 남지 않아, 기다린 뒤 같은 Idempotency-Key로 다시 보내면 정상 처리 |
| Valkey 장애 | 한도 확인을 건너뛰고 요청을 받음(fail-open). 경고 로그는 10초에 한 번. API는 Valkey 없이도 실행됨 |

한계: 요청 수를 세고 `targets`의 수는 세지 않아, 한 요청이 최대 50개 Delivery를 만들 수 있습니다. 요청 한도는 API Key별이라 한 조직이 Key를 여러 개 만들면 그만큼 더 요청할 수 있고, 전체 발송량은 [월 발송 상한](#월-발송-상한)이 제한합니다. 대시보드(Clerk)에서 보내는 `/v1/projects/:projectId/messages`는 한도를 걸지 않았습니다.

SDK는 429의 `Retry-After`만큼 기다린 뒤 다시 보냅니다. `Retry-After`는 정수 초라서 실제 대기보다 길 수 있습니다(예: 50ms면 충분해도 1초).

## 월 발송 상한

조직마다 한 달에 접수할 수 있는 발송(Delivery) 수를 제한합니다. 넘으면 거절합니다.

```http
HTTP/1.1 403 Forbidden
{ "error": { "code": "USAGE_LIMIT_EXCEEDED", "message": "...", "details": { "limit": 10000, "used": 10000, "requested": 1, "resetsAt": "2027-01-01T00:00:00.000Z" } } }
```

| 항목 | 내용 |
|---|---|
| 세는 단위 | 접수한 Delivery 수. 메시지 하나에 대상이 셋이면 3, Batch는 받는 사람 수. 재시도는 같은 Delivery라 세지 않음 |
| 기간 | UTC 기준 달. 다음 달 1일 0시(UTC)에 초기화. 조직의 시간대와 무관 |
| 상한 | `organization.monthly_delivery_limit`, 비어 있으면 `MONTHLY_DELIVERY_LIMIT`(기본 10000, 추정치). 플랜별 값은 아직 없음 |
| 정확성 | 검사와 증가가 한 UPDATE이고 발송 접수와 같은 트랜잭션이라 동시 요청도 상한을 넘지 못함. 거절되거나 접수에 실패하면 센 수도 롤백 |
| 거절 | 아무것도 저장하지 않고 Idempotency-Key도 남기지 않아, 상한이 풀린 뒤 같은 키로 다시 보낼 수 있음. 429가 아니라 403이라 SDK가 자동으로 다시 보내지 않음 |
| 예약 | 접수한 달에 셈. 예약 시각 전에 취소하면 접수한 달의 사용량에서 차감 |
| 조회 | `GET /v1/usage` → `{ period, used, limit, resetsAt }` |

한계:
- 같은 조직의 접수는 사용량 행에서 짧게 순서대로 처리됩니다. 한 조직의 초당 접수량이 매우 높아지면 이 행에서 요청이 밀릴 수 있습니다.
- 예약을 다음 달 시각으로 잡아도 접수한 달에 셉니다.
- 발송이 최종 실패해도 돌려주지 않습니다(접수 기준).

## 대량 발송 (`POST /v1/batches`)

한 채널로 같은 내용을 여러 사람에게 보냅니다. 받는 사람마다 Message 하나가 만들어지므로 발송 상태, 재시도, 이력은 기존 메시지와 같습니다.

```http
POST /v1/batches
{ "channelId": "...", "templateId": "...", "variables": { "plan": "pro" },
  "recipients": [{ "to": "a@example.com", "variables": { "name": "가" } }, ...] }
```

| 항목 | 내용 |
|---|---|
| 접수 | 요청과 Outbox 이벤트 하나만 저장하고 202 응답. 받는 사람은 최대 1000명, 요청 본문은 최대 2MB(API 전체에 적용) |
| 펼치기 | Worker가 100명씩 한 트랜잭션으로 Message + Delivery + Outbox 이벤트 생성. `expandedCount`가 진행 위치이고 `(batchId, batchIndex)` 유니크 키가 중복을 막아, 도중에 죽거나 같은 이벤트가 두 번 와도 정확히 N건 |
| 검증 | 채널, 이메일 주소, 템플릿 변수를 받는 사람 전원에 대해 접수 전에 검사. 하나라도 틀리면 전체를 거절(422, `recipients[i].variables.name` 경로, 최대 20개). 저장하지 않으므로 같은 Idempotency-Key로 고쳐서 다시 보낼 수 있음 |
| 템플릿 | 접수 시점의 원문을 Batch에 저장하고 펼칠 때 치환. 이후에 템플릿을 고쳐도 내용은 그대로 |
| 상태 | `GET /v1/batches/:id`. 저장하지 않고 Message 상태를 세어 계산(`SCHEDULED`/`EXPANDING`/`PROCESSING`/`COMPLETED`/`COMPLETED_WITH_FAILURES`/`CANCELED`). 발송마다 Batch 행을 갱신하면 그 행에 쓰기가 몰리기 때문 |
| 예약 | `scheduledAt`이 되면 펼침(Outbox `availableAt`). 취소(`POST /v1/batches/:id/cancel`)는 예약 시각 전에만 가능하며, 그때는 Message가 아직 없음 |
| 요청 한도 | 대량 발송은 따로 셈(`API_RATE_LIMIT_BATCH_PER_SEC`, 기본 0.5). 1000건짜리 요청이 일반 쓰기 한도의 토큰 하나로 통과하지 않게 하기 위함 |

한계:
- 대량 발송은 받는 사람을 지정할 수 있는 채널만 지원합니다.
  - Email: `recipients`가 필수입니다.
  - Telegram: `to`가 없으면 채널의 `chatId`로 1건 보냅니다.
  - Slack, Discord: 목적지가 채널 설정의 한 곳뿐이라 400으로 거절합니다. `POST /v1/messages`를 사용합니다. 캠페인으로는 보낼 수 있고, 실행마다 1건입니다.
  - `recipients`를 빈 배열(`[]`)로 보내면 400입니다.
  - Slack DM(사용자 ID로 보내기)은 아직 지원하지 않습니다.
- **채널 하나, 본문 하나**의 요청입니다. 채널이 여럿이거나 사람마다 본문이 다르면 요청을 나눕니다.
- **발송 속도는 이 기능이 정하지 않습니다.** 접수와 펼치기는 빠르지만 실제 발송은 Provider별 Worker 동시성과 Rate Limit을 따릅니다. 큰 Batch가 같은 채널의 다른 발송과 큐를 나눠 쓰므로 그만큼 늦어집니다.
- 펼치는 사이에 채널이 꺼지거나 삭제되면 그 사람들의 Message는 `CHANNEL_UNAVAILABLE`로 실패해 남습니다. 채널을 다시 켠 뒤 메시지별 재시도로 보냅니다. Batch 단위 재시도는 아직 없습니다.
- 펼치기는 Outbox Dispatcher 안에서 실행됩니다. 큰 Batch를 펼치는 동안 다른 이벤트 처리가 잠시 늦어질 수 있습니다.
- 대시보드의 "대량 발송" 탭에서 받는 사람 목록(한 줄에 한 명, 템플릿이면 `to,name` 머리글의 CSV)을 붙여넣어 보내고, 목록과 상세에서 진행 상황을 봅니다. 대량 발송의 메시지는 "메시지" 탭 목록에서 빠집니다(`excludeBatch`). SDK는 `client.batches.create/get/cancel`로 호출합니다.

## 캠페인 (반복 발송)

정해진 일정마다 같은 받는 사람 목록에 보냅니다. 예정 시각마다 [대량 발송](#대량-발송-post-v1batches) 하나가 만들어지므로 발송, 재시도, 진행 상황은 대량 발송과 같습니다. 지금은 대시보드(`/v1/projects/:projectId/campaigns`, Clerk 인증)에서만 다룹니다. API Key용 엔드포인트와 SDK는 없습니다.

| 항목 | 내용 |
|---|---|
| 내용 | 채널, 본문 또는 템플릿, 기본 변수, 받는 사람(최대 1000명). 대량 발송과 같은 검증 규칙 |
| 일정 | 매일 / 매주(요일 선택) / 매월(N일)의 현지 `HH:MM`과 IANA 시간대(필수). cron 문자열은 받지 않아 하루 한 번보다 자주 보낼 수 없음 |
| 서머타임 | 없는 시각(건너뛰는 시간)은 뒤의 시각으로 넘기고(02:30 → 03:30), 두 번 있는 시각은 첫 번째만 사용. 매월 31일처럼 없는 날은 그 달의 마지막 날 |
| 스케줄러 | Worker가 `nextRunAt`이 지난 캠페인을 `FOR UPDATE SKIP LOCKED`로 가져옴. 실행 기록, 사용량 예약, Batch 생성, 다음 시각 갱신은 한 트랜잭션. `(campaignId, occurrenceAt)` 유일 키 덕분에 Worker가 여러 대이거나 재시작해도 같은 예정 시각은 한 번만 실행 |
| 놓친 실행 | 예정 시각에서 `CAMPAIGN_GRACE_MS`(기본 10분)가 지나도록 시작하지 못하면 `FAILED / MISSED`로 기록하고 보내지 않음. Worker가 며칠 꺼져 있었으면 예정 시각마다 한 건씩 기록 |
| 월 상한 | 받는 사람 수만큼 전부 예약하거나 아무것도 하지 않음. 모자라면 `SKIPPED / USAGE_LIMIT_EXCEEDED`로 기록. 건너뛴 실행은 나중에 다시 보내지 않고, 다음 예정 시각에는 정상 실행 |
| 채널·템플릿 | 실행할 때 다시 검사. 채널이 꺼졌거나 템플릿 변수가 모자라면 그 실행만 사유와 함께 `FAILED`이고 스케줄은 유지 |
| 수정 | 다음 실행부터 반영. 다음 실행 시각을 지금 기준으로 다시 계산하며, 이미 만든 Batch는 그대로. 중지(`enabled: false`)하면 `nextRunAt`을 비움 |
| 기록 | `GET .../campaigns/:id/runs`. 실행됨(`CREATED`, Batch 링크), 건너뜀(`SKIPPED`), 실패(`FAILED`)가 사유와 함께 남음. 실패는 `campaign.failed` Webhook으로도 받을 수 있음 |

한계:
- 실행이 아무것도 보내지 못하면 `campaign.failed` Webhook으로만 알립니다. 이메일이나 대시보드 알림은 없습니다.
- 받는 사람이 캠페인 안에 저장되어 있어 목록을 바꾸려면 캠페인을 수정해야 합니다(연락처 목록 기능은 없음).
- Worker는 10초(`CAMPAIGN_POLL_INTERVAL_MS`)마다 예정 시각을 확인합니다. 실행은 예정 시각보다 최대 그만큼 늦습니다.
- 수정하거나 다시 시작하면 다음 실행 시각을 지금 기준으로 다시 계산하므로, 그때까지 처리되지 않은 예정 시각은 `MISSED` 기록 없이 사라집니다. 평소에는 Worker 확인 주기(약 10초) 안이지만, Worker가 꺼져 있던 동안에 수정하면 그 기간 전체가 해당합니다.
- 캠페인을 삭제하면 실행 기록도 지워지고, 이미 만든 Batch는 남습니다.
- Worker에도 `MONTHLY_DELIVERY_LIMIT` 기본값이 필요합니다. API와 같은 값으로 두세요(조직별 상한은 DB 값이라 둘 다 같습니다).

## SDK (`@naru/sdk`)

`fetch`만 쓰고 의존성이 없는 TypeScript 클라이언트입니다. 아직 `private`이라 npm에 배포하지 않았습니다(배포 시 `@naru/contracts`의 타입을 번들할지 정해야 합니다).

```ts
import { Naru } from '@naru/sdk';

const naru = new Naru({ apiKey: process.env.NARU_API_KEY!, baseUrl: 'https://api.example.com' });

const message = await naru.messages.create(
  { text: '주문 1024가 접수됐습니다', targets: [{ channelId: '...' }], scheduledAt: new Date('2026-12-08T09:00:00+09:00') },
  { idempotencyKey: 'order-1024' }, // 생략하면 호출마다 새로 만든다
);
const detail = await naru.messages.get(message.id);
```

| 항목 | 내용 |
|---|---|
| 메서드 | `messages.create / get / list / retry / cancel`, `batches.create / get / cancel` |
| 재시도 | `create`, `get`, `list`는 네트워크 오류와 500·502·503·504, 429를 재시도(기본 2회, 지수 백오프+지터). `create`는 재시도에도 같은 Idempotency-Key를 써서 한 번만 생성. `retry`와 `cancel`은 두 번 보내면 중복 처리될 수 있어 429만 재시도 |
| Retry-After | 초 단위와 HTTP 날짜를 모두 읽음. 30초 넘게 기다리라고 하면 기다리지 않고 오류 반환 |
| 오류 | API 오류는 `NaruError`(`status`, `code`, `details`, `requestId`), 응답을 못 받으면 `NaruConnectionError`(`timedOut`) |
| Webhook 검증 | `@naru/sdk/webhook`의 `verifyWebhookSignature`, `parseWebhookEvent`. 본문 원문, 5분 허용 시각, 상수 시간 비교. Node.js 전용이라 클라이언트와 별도 경로로 분리 |

한계: 응답 타입은 `packages/sdk`에 따로 있어 `apps/web/src/lib/types.ts`와 중복입니다. 채널·템플릿·캠페인·Webhook 등록은 SDK에 없고, 메시지와 대량 발송만 다룹니다.

## 실행 설정

API 문서(Swagger UI)는 `/docs`, OpenAPI JSON은 `/docs-json`에 있습니다. 요청 스키마는 `packages/contracts`의 zod 스키마에서 만듭니다. `NODE_ENV=production`에서는 꺼지며 `SWAGGER_ENABLED`로 바꿀 수 있습니다.

API와 Worker는 루트의 `.env`를 읽고, 이미 설정된 환경 변수가 있으면 그 값을 우선합니다. 부팅할 때 `apps/*/src/config/env.ts`의 스키마로 검사해서 필수 값이 없으면 뜨지 않습니다. 웹에서는 `PUBLIC_`으로 시작하는 변수만 브라우저에 노출됩니다.

## 버전 선택

- **전체 ESM**: NestJS 12가 ESM 전용이라 `apps/api`, `apps/worker`뿐 아니라 `packages/*`도 ESM(`NodeNext`, `.js` 확장자 import)으로 통일했습니다. CJS 호환 문제(예: ioredis 기본 export)를 줄이고, 이후 web이 공용 패키지를 그대로 import할 수 있게 하기 위함입니다. Prisma 클라이언트도 `moduleFormat = "esm"`로 생성합니다.
- **Prisma 7.10.1**(안정판). npm `latest` 태그가 8.0 릴리스 후보였기 때문에 선택하지 않았습니다. 연결 URL은 `prisma.config.ts`에서 관리하고 런타임은 `@prisma/adapter-pg`를 사용합니다.
- **TypeScript 6**. 7.0은 Nest CLI가 요구하는 컴파일러 API를 제공하지 않습니다.
