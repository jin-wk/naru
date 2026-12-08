# NotifyHub 구현 노트

> 프로젝트 소개는 [README](../README.md)에 있습니다. 이 문서는 단계별 구현 내용, 한계, 장애 주입 검증 결과를 자세히 적은 기록입니다.

Email, Slack, Discord, Telegram을 하나의 API로 묶는 **B2B Notification Gateway SaaS**입니다.
개발자는 REST API로 메시지를 보내고, 비즈니스 사용자는 웹 대시보드에서 채널·템플릿·발송 내역을 관리합니다.

> **진행 상태**: Phase 1(Foundation), Phase 2(Messaging Core) 완료. Phase 3(Reliability) 완료. Phase 4(Dashboard) 진행 중.
> 이 README는 구현된 것과 설계만 된 것을 구분해서 적습니다. 아래 표기를 참고하세요.
> ✅ 구현·검증됨 · 📐 설계 완료, 구현 예정

## 이 프로젝트에서 다루는 문제

알림 발송은 단순해 보이지만, 외부 Provider(Resend, Slack 등)는 언제든 실패하고 느려지고 중복될 수 있습니다.
이 프로젝트의 중심은 기능 수가 아니라 **"실패해도 메시지가 유실되거나 중복 발송되지 않게 하는 설계"** 입니다.

| 문제 | 설계 |
|---|---|
| DB에는 저장됐는데 큐 등록 전에 서버가 죽는다 | **Transactional Outbox**: 메시지 저장과 같은 트랜잭션에 이벤트를 기록하고, Worker의 Dispatcher가 큐에 등록 ✅ |
| Valkey(큐)가 비워지거나 Worker가 죽는다 | PostgreSQL을 진실 원천으로 두고 **Reconciler**가 DB와 큐 상태를 주기적으로 대조·복구 ✅ |
| 클라이언트가 요청을 재시도한다 | `Idempotency-Key` + 요청 해시 비교, 같은 키에 다른 요청이면 409 ✅ |
| Provider가 일시 장애/429를 반환한다 | 지수 백오프 + jitter 재시도, Provider 큐별 Rate Limit·Timeout·채널별 Circuit Breaker ✅ |
| 여러 Worker가 같은 작업을 잡는다 | 조건부 UPDATE(`→ SENDING`)로 상태 전이를 원자화 ✅ |
| Exactly-once는 불가능하다 | at-least-once를 전제로, Provider idempotency key(`deliveryId`)를 지원하는 곳은 전달해 중복 최소화 ✅ |

## 아키텍처

```mermaid
flowchart LR
  Client[SDK / REST client] -->|API Key| API
  Web[Web Dashboard<br/>React 19] -->|Clerk JWT| API
  API[API<br/>NestJS] -->|"1 tx: Message + Delivery + OutboxEvent"| PG[(PostgreSQL)]
  Worker[Worker<br/>NestJS standalone] -->|poll outbox| PG
  Worker -->|enqueue| Q[(Valkey<br/>BullMQ)]
  Q --> Worker
  Worker -->|Provider Adapter| P[Resend · Slack · Discord · Telegram]
  Worker -->|attempts, status| PG
  Worker -->|signed webhook| Customer[Customer endpoint]
```

- **API**: 인증·권한·Rate Limit·저장만 담당. Provider를 호출하지 않고 큐에 직접 넣지도 않습니다.
- **Worker**: Outbox → BullMQ 등록, 발송, 재시도, Webhook 전달을 담당하는 유일한 실행 주체입니다.
- API와 Worker는 **Modular Monolith**로 같은 도메인 코드를 공유하되, 독립적으로 실행·배포됩니다.
- 외부 Provider 호출은 **DB 트랜잭션 밖에서만** 실행합니다.

### 발송 흐름 ✅
1. 클라이언트가 `POST /v1/messages` 요청
2. API Key, 권한, Rate Limit 검증
3. **한 트랜잭션**으로 Message / Delivery / OutboxEvent 저장
4. Outbox Dispatcher가 `FOR UPDATE SKIP LOCKED`로 미처리 이벤트를 조회
5. BullMQ에 작업 등록 (`jobId` 고정으로 중복 등록 방지)
6. Worker가 Provider Adapter로 발송, 시도마다 DeliveryAttempt 기록
7. 결과에 따라 상태 전이, 필요 시 고객 Webhook 전달

### Delivery 상태 전이 ✅
```
PENDING → QUEUED → SENDING → SENT → (DELIVERED)
                      │  └─ 일시 실패 → RETRY_WAIT → QUEUED
                      └──── 영구 실패/재시도 소진 → FAILED ──(수동 재시도)→ PENDING
          (발송 전) 취소 → CANCELED
```
Message 상태는 Delivery들로부터 파생합니다(COMPLETED / PARTIALLY_FAILED 등). 발송 이력은 덮어쓰지 않고 DeliveryAttempt에 append-only로 쌓습니다.

## 데이터 모델 ✅

`Organization` 단위로 데이터를 격리하고, 모든 테이블이 `organizationId`를 직접 보유합니다.
Prisma 스키마와 초기 마이그레이션이 적용되어 있고 13개 도메인 테이블을 만듭니다.

```mermaid
erDiagram
  Organization ||--o{ Project : owns
  Organization ||--o{ OrganizationMember : has
  Project ||--o{ ApiKey : has
  Project ||--o{ Channel : has
  Project ||--o{ Template : has
  Project ||--o{ Message : has
  Message ||--o{ Delivery : "1..N"
  Channel ||--o{ Delivery : "sends via"
  Delivery ||--o{ DeliveryAttempt : "append-only"
  Project ||--o{ WebhookEndpoint : has
  WebhookEndpoint ||--o{ WebhookEvent : has
```

보안 원칙
- API Key는 원문을 저장하지 않고 SHA-256 해시만 저장합니다. 비교는 timing-safe로 수행합니다.
- Provider 자격 증명은 AES-256-GCM으로 암호화해 저장하고 `keyVersion`으로 키 회전을 지원합니다.
- 큐 payload에는 `deliveryId`만 담고 본문·자격 증명은 담지 않습니다. Valkey에는 민감 정보가 남지 않습니다.

## Provider Adapter ✅

Provider 추가가 발송 로직 수정으로 이어지지 않도록 단일 인터페이스로 격리합니다.

```ts
interface MessageProvider {
  send(input: SendMessageInput): Promise<SendMessageResult>;
}

type SendMessageResult =
  | { ok: true; providerMessageId?: string }
  | { ok: false; retryable: boolean; code: string; message: string; retryAfterMs?: number };
```

- 어댑터는 예외 대신 `retryable` 여부가 담긴 결과 타입을 반환하고, Worker는 분기만 합니다.
- 새 Provider는 어댑터 파일과 레지스트리 등록만으로 추가됩니다. Email(Resend), Slack, Discord, Telegram 어댑터가 `packages/provider-sdk`에 구현되어 있고, SDK 없이 `fetch`만 사용합니다.
- 실패 분류: 5xx·429·네트워크·타임아웃은 재시도 가능, 그 외 4xx는 영구 실패입니다. Slack Web API처럼 HTTP 200에 `ok:false`로 실패를 알리는 경우도 본문의 오류 코드로 분류합니다.
- 사용자가 등록하는 웹훅 URL은 기본적으로 Slack/Discord 공식 호스트(HTTPS)만 허용해 SSRF를 완화합니다.

## 기술 스택과 선택 이유

| 영역 | 선택 | 이유 / 트레이드오프 |
|---|---|---|
| Backend | NestJS 12, TypeScript(strict) | 모듈·DI로 도메인 경계를 강제. API는 Express 없이 `@nestjs/platform-node`의 `NodeAdapter`(`node:http`) 사용 |
| DB | PostgreSQL(Neon), Prisma 7 | 트랜잭션 Outbox에 적합. Neon은 pooler 연결 수 제한이 있어 런타임(pooled)과 마이그레이션(direct) URL을 분리 |
| Queue | BullMQ + Valkey | 지연·재시도·동시성 내장. Valkey는 유실될 수 있으므로 영구 데이터는 PostgreSQL에만 저장 |
| Auth | Clerk | 인증 구현 비용 절감. 벤더 종속을 줄이려 Organization은 자체 테이블을 원천으로 두고 Clerk ID는 매핑만 |
| Frontend | React 19, TanStack Router/Query, Rsbuild | 라우팅·서버 상태를 라이브러리에 위임 |
| Tooling | pnpm, Turborepo, Biome | 모노레포 빌드 캐시, 린트·포맷 단일화 |
| Local infra | Kiri(Docker 호환 런타임) + Compose | Valkey, PostgreSQL을 로컬에서 실행 |

의도적으로 하지 않은 것: 별도 `domain` 패키지나 Repository 계층, 이벤트 소싱, 마이크로서비스 분리. 초기에는 불필요한 복잡도라고 판단했습니다.

### 버전 선택 기록
- **전체 ESM**: NestJS 12가 ESM 전용이라 `apps/api`, `apps/worker`뿐 아니라 `packages/*`도 ESM(`NodeNext`, `.js` 확장자 import)으로 통일했습니다. CJS 호환 문제(예: ioredis 기본 export)를 줄이고, 이후 web이 공용 패키지를 그대로 import할 수 있게 하기 위함입니다. Prisma 클라이언트도 `moduleFormat = "esm"`로 생성합니다.
- **Prisma 7.10.1**(안정판). npm `latest` 태그가 8.0 릴리스 후보였기 때문에 선택하지 않았습니다. 연결 URL은 `prisma.config.ts`에서 관리하고 런타임은 `@prisma/adapter-pg`를 사용합니다.
- **TypeScript 6**. 7.0은 Nest CLI가 요구하는 컴파일러 API를 제공하지 않습니다.

## 저장소 구조

```text
apps/
  api/        NestJS HTTP API — 인증(Clerk, API Key), 프로젝트·API Key·채널·메시지, Outbox 기록
  worker/     NestJS standalone — Outbox Dispatcher, Provider별 BullMQ 컨슈머, 발송·이력 기록
  web/        React 19 + TanStack Router/Query + Rsbuild + Tailwind CSS 대시보드
packages/
  database/   Prisma 스키마·마이그레이션, 클라이언트 팩토리
  contracts/  zod 요청 스키마, 에러 코드, 큐·잡 타입
  provider-sdk/ MessageProvider 인터페이스 + Email/Slack/Discord/Telegram 어댑터
  shared/     AES-256-GCM 암호화, 상태 전이·Message 상태 파생, 환경 변수 로더
tests/
  unit/       패키지별 단위 테스트
  e2e/        장애 주입 E2E, 테스트용 API 서버와 HTTP sink
```

## 현재 구현된 것 (Phase 1)

- ✅ pnpm + Turborepo 모노레포, Biome, TypeScript strict
- ✅ NestJS API: `/health`, Clerk JWT 검증 가드(키 미설정 시 부팅은 허용하고 보호 경로만 503), CORS
- ✅ NestJS Worker: Valkey 연결 + BullMQ 큐/워커, 연결 검증용 `ping` 잡 처리, health 엔드포인트
- ✅ React 앱: Clerk 로그인 → API에 세션 토큰을 실어 호출(로그인·토큰 검증 흐름 확인), API health 표시
- ✅ Prisma 스키마 13개 모델 + 초기 마이그레이션, 로컬 PostgreSQL/Valkey Compose
- ✅ 빌드(7/7)·타입 검사(9/9)·린트 통과, API/Worker/Web 로컬 기동 확인

## 현재 구현된 것 (Phase 2)

| 영역 | 내용 |
|---|---|
| 인증 | 대시보드: Clerk JWT, 첫 로그인 시 개인 Organization 자동 생성(동시 요청에도 1개만 생성). SDK: API Key (`nh_live_<prefix>_<secret>`) |
| API Key | 원문은 발급 시 한 번만 반환, DB에는 prefix와 SHA-256만 저장, `timingSafeEqual` 비교, 폐기·만료 |
| 채널 | Email/Slack/Discord/Telegram, 자격 증명은 AES-256-GCM 암호화 저장(`keyVersion`) |
| 발송 | `POST /v1/messages`는 한 트랜잭션에 Message·Delivery·OutboxEvent를 저장하고 202 반환 |
| Worker | Outbox Dispatcher(`FOR UPDATE SKIP LOCKED`) → Provider별 BullMQ 큐 → 조건부 UPDATE로 발송권 선점 → 시도마다 DeliveryAttempt 기록 → Message 상태 자동 집계 |
| 검증 | Nest 12 내장 Standard Schema 파이프 + zod, 에러는 `{ error: { code, message, details, requestId } }`로 통일 |

주요 엔드포인트

| 인증 | 엔드포인트 |
|---|---|
| Clerk | `GET /v1/me`, `POST·GET /v1/projects`, `POST·GET·DELETE /v1/projects/:id/api-keys`, `POST·GET /v1/channels`, `PATCH·DELETE /v1/channels/:id`, `/v1/projects/:projectId/messages`(발송·조회·재시도·예약 취소), `/v1/templates`, `GET /v1/analytics/usage`, `/v1/webhooks`(아래 Phase 3) |
| API Key | `POST /v1/messages`, `GET /v1/messages`(커서 페이지네이션), `GET /v1/messages/:id`(시도 이력 포함), `POST /v1/messages/:id/retry`, `POST /v1/messages/:id/cancel` |

Phase 2 시점의 한계(재시도와 Reconciler는 아래 Phase 3에서 해결): 재시도가 없어 재시도 가능한 실패도 `FAILED`로 기록하고 분류(`FAILED_RETRYABLE`)만 남깁니다. `SENDING`에서 Worker가 죽은 Delivery를 복구하는 Reconciler, Idempotency-Key, Provider Rate Limit, Circuit Breaker도 Phase 2에는 없었습니다.

### 검증 방법과 결과

Provider 대신 로컬 HTTP sink(`tests/e2e/sink.mjs`)를 사용해 종단 간 동작을 확인했습니다. Clerk 토큰은 브라우저 로그인이 필요해서, E2E 서버(`tests/e2e/api-server.mjs`)는 Clerk 가드만 헤더 기반 가짜 가드로 바꾸고 나머지(API Key 가드, 검증, 예외 필터, 서비스, DB, Worker)는 실제 코드를 사용합니다.

| 시나리오 | 결과 |
|---|---|
| Slack + Discord 모두 성공 | Delivery 2건 `SENT`, Message `COMPLETED` |
| Provider 400 | `FAILED_PERMANENT`, Message `FAILED` |
| 한쪽만 500 | Message `PARTIALLY_FAILED`, 실패 쪽 `FAILED_RETRYABLE` |
| 429 + Retry-After | `FAILED_RETRYABLE` |
| 응답 지연 | 10초에서 중단, `TIMED_OUT` |
| 이미 `SENT`인 Delivery의 작업을 강제로 다시 등록 | 발송 없음(sink 요청 수 불변), 시도 이력 1건 유지 |
| Dispatcher가 `PROCESSING` 상태로 죽은 이벤트 | 자동 복구 후 `PUBLISHED`, 중복 발송 없음 |
| Outbox 발행 실패 | 시도 횟수 증가와 지수 백오프, `lastError` 기록 |
| 타 조직의 키·채널·메시지 접근 | 404 / 422로 차단 |
| 5건 동시 첫 로그인 | 조직 1개만 생성 |

단위 테스트(`pnpm test`): 암호화 왕복·변조 탐지, 상태 파생·전이, 4개 어댑터의 요청 형식과 실패 분류(local server 기반), 재시도 지연 계산, 요청 해시, Circuit Breaker 상태 전이, Webhook 서명·SSRF 방어, SDK의 재시도·Idempotency-Key 재사용·서명 검증. 총 81건.

**아직 검증하지 못한 것**
- 실제 Resend, Slack, Discord, Telegram 서버에 대한 발송. 어댑터는 요청 형식과 실패 분류를 로컬 서버로만 확인했습니다.
- Clerk 보호 엔드포인트(`/v1/projects` 등)의 실제 Clerk 토큰 경로. Clerk 가드는 Phase 1에서 로그인과 `/v1/me`로 확인했고, 이번 E2E에서는 가짜 가드를 썼습니다.
- Worker 다중 인스턴스 동시 실행은 Rate Limit 합산만 확인했습니다. Valkey 유실과 Worker 강제 종료는 아래 Phase 3의 장애 주입 검증에서 다룹니다.

## 현재 구현된 것 (Phase 3: 재시도·복구·Idempotency·발송 제어·Webhook)

| 영역 | 내용 |
|---|---|
| 재시도 | 재시도 가능한 실패는 `RETRY_WAIT`로 두고 다음 시각을 PostgreSQL(Outbox `availableAt`)에 예약. 지수 백오프 + jitter(5초부터 최대 15분), `Retry-After` 존중, 총 시도 횟수는 채널의 `maxAttempts`(기본 5) |
| Reconciler | `SENDING`에 멈춘 Delivery 회수(`WORKER_LOST`), 큐에서 사라진 작업 재등록, 발행 후 7일 지난 Outbox 정리. Valkey 유실에 영향받지 않도록 BullMQ 반복 작업이 아닌 Worker 내부 루프로 실행 |
| 경합 방지 | 결과 기록과 복구는 모두 조건부 UPDATE. 회수된 시도의 늦은 결과는 덮어쓰지 않음 |
| Idempotency | `POST /v1/messages`의 `Idempotency-Key` 헤더(선택). 키·응답을 메시지와 같은 트랜잭션에 저장해 24시간 동안 처음 응답을 재반환. 다른 본문에 재사용하면 409 `IDEMPOTENCY_KEY_REUSED`. 성공한 요청만 기억하므로 4xx·5xx 뒤에는 같은 키로 다시 시도 가능 |
| 수동 재시도 | `POST /v1/messages/:id/retry`. 최종 실패한 Delivery만 다시 발송(삭제·비활성 채널 제외), 시도 번호는 이어지고 재시도 예산은 새로 부여. 대상이 없으면 409 |
| Rate Limit | Provider 큐별 초당 발송 한도(BullMQ limiter). 기본 Email 2, Slack 10, Discord 10, Telegram 25이며 환경 변수로 변경. 모든 Worker가 합산해서 지킴 |
| Circuit Breaker | **채널별**. 재시도 가능한 실패가 5회 연속이면 30초 차단한 뒤 1건만 시험 발송. 4xx 영구 실패와 429는 장애로 세지 않음. 차단된 작업은 발송 시도를 쓰지 않고 BullMQ에서 지연(반복해서 막히면 간격을 두 배씩, 최대 5분) |

발송 제어의 한계:

- Rate Limit은 플랫폼 전체의 Provider 큐 단위입니다. 채널·수신자별 한도(예: Slack 웹훅 채널당 초당 1건)는 429의 `Retry-After`에 맡깁니다.
- Circuit Breaker 상태는 Worker 프로세스 메모리에 있어 Worker끼리 공유하지 않고, 재시작하면 초기화됩니다. 단위를 Provider가 아닌 채널로 둔 것은 한 고객의 고장 난 웹훅이 다른 고객의 발송을 막지 않게 하기 위해서입니다.
- 지연된 작업도 다시 꺼낼 때 큐의 발송 한도를 소비합니다. 죽은 채널에 작업이 많이 쌓이면 같은 Provider의 다른 발송이 느려질 수 있습니다.
- 죽은 채널의 Delivery는 시험 발송 때만 시도 횟수를 쓰므로, 쌓인 작업이 많을수록 `FAILED`가 되기까지 오래 걸립니다.
- 차단 중인 Delivery는 API에서 `QUEUED`(또는 `RETRY_WAIT`)로 보입니다.

### 고객 Webhook

프로젝트에 URL을 등록하면 발송 결과를 `POST`로 알립니다. 대시보드(Clerk) 인증을 사용합니다.

| 엔드포인트 | 설명 |
|---|---|
| `POST /v1/webhooks` | 등록(`projectId`, `url`, `events`). 서명 secret은 이 응답에서만 반환 |
| `GET /v1/webhooks?projectId=` | 목록 |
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
const timestamp = req.headers['x-notifyhub-timestamp'];
const signature = req.headers['x-notifyhub-signature'];
const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
const valid =
  Math.abs(Date.now() / 1000 - Number(timestamp)) < 300 &&
  signature.length === expected.length &&
  timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
```

한계: 시도별 이력 테이블 없이 마지막 상태 코드와 오류만 남깁니다. `webhook` 큐를 모든 고객이 공유하므로 느린 수신 서버가 다른 고객의 알림을 늦출 수 있습니다. 계속 실패하는 엔드포인트의 자동 비활성화와 secret 교체는 아직 없습니다.

발송은 at-least-once입니다. Worker가 Provider에 전달한 직후 결과를 저장하기 전에 죽으면 재시도가 중복 발송이 될 수 있습니다. Email(Resend)은 `Idempotency-Key`로 막지만 Slack, Discord, Telegram은 막을 수 없습니다.

### 장애 주입 검증

`pnpm e2e`(빌드 포함)로 재현합니다. 전용 DB(`notifyhub_e2e`)와 Valkey DB 1을 쓰며 준비 방법은 `tests/e2e/reliability.mjs` 상단에 있습니다.

| 시나리오 | 결과 |
|---|---|
| 두 번 500 후 성공 | 3번째 시도에 `COMPLETED` |
| 계속 500 | 정확히 5회 시도 후 `FAILED` |
| 400 | 재시도 없이 `FAILED` |
| 429 + `Retry-After: 2` | 2초 이후에 재시도 |
| 발송 중 Worker `SIGKILL` | `WORKER_LOST` 기록 후 재시도해 `COMPLETED` |
| `QUEUED` 상태에서 Valkey 비우기 | 재등록 후 `COMPLETED`, 각 1회 발송 |
| `RETRY_WAIT` 상태에서 Valkey 비우기 | 예약대로 이어져 종단 상태 도달 |
| 큐에 밀려 있는 작업 / 실패 상태로 남은 작업 | 중복 등록하지 않음 / 제거 후 재등록 |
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

## 현재 구현된 것 (Phase 4 진행 중: 대시보드·메시지·템플릿·통계)

| 영역 | 내용 |
|---|---|
| 웹 | React 19 + TanStack Router/Query + Tailwind CSS 4, Pretendard(직접 호스팅). 로그인 전 소개 화면, 다크 테마 사이드바 대시보드, 개요 지표와 차트, 생성·수정은 옆 패널, 채널별 전달 경로 표시, 좁은 화면 대응 |
| 프로젝트 | 생성·목록 |
| API Key | 발급(원문은 한 번만 표시)·목록·폐기 |
| 채널 | 타입별 입력 폼, 수정, 자격 증명 교체, 사용 중지, 삭제 |
| 채널 API | `PATCH /v1/channels/:id`, `DELETE /v1/channels/:id`(soft delete, 이름 재사용 가능). 중지·삭제한 채널의 대기 중 Delivery는 보내지 않고 `FAILED`(`CHANNEL_DISABLED`) 처리 |
| 메시지 | 채널을 골라 발송(중복 제출은 `Idempotency-Key`로 방지), 이력(커서 페이지네이션), Delivery·시도 타임라인, 실패 건 재시도. 처리 중이면 2초마다 갱신 |
| 메시지 API | `/v1/projects/:projectId/messages`(발송·목록·상세·재시도). Clerk 인증과 프로젝트 소유 확인을 쓰며 브라우저에 API Key를 두지 않음 |
| 템플릿 | `/v1/templates` 생성·목록·수정·삭제. `{{name}}` 치환(한 번만, 이스케이프 없음), 변수가 빠지면 422. 발송에 `templateId`·`variables`를 쓰며 메시지에는 치환된 본문을 저장 |
| 개요·통계 | `GET /v1/analytics/usage`(24시간·7일·30일): 접수 수, 전달 성공률, 실패, 진행 중, 시도 p95, 시간대별 추이, 채널 상태, 최근 실패. Postgres 집계 |
| 목록 필터 | 상태, 채널, 검색어(ID·제목·본문·받는 사람) |
| Webhook 화면 | 받을 주소 등록(서명 secret은 한 번만 표시)·삭제, 전달 이력, 실패한 이벤트 재전송, 서명 검증 예제. 수정과 테스트 전송은 아직 없음 |

멤버 초대는 이후 단계로 미뤘습니다.

## 현재 구현된 것 (Phase 5 진행 중: 예약 발송, SDK)

`POST /v1/messages`에 `scheduledAt`(ISO 8601, 시간대 포함)을 넣으면 그 시각에 보냅니다.

```json
{ "text": "점검 안내", "scheduledAt": "2026-12-08T09:00:00+09:00", "targets": [{ "channelId": "..." }] }
```

| 항목 | 내용 |
|---|---|
| 대기 방식 | 별도 스케줄러 없이 Outbox 이벤트의 `availableAt`을 예약 시각으로 둔다. 대기가 DB에 있어 Valkey를 비워도 예약이 남는다 |
| 범위 | 미래이고 30일 이내. 지난 시각은 즉시 발송으로 바꾸지 않고 400. 시각 검사는 Idempotency 재생 뒤에 해서, 시각이 지난 뒤 같은 키로 다시 보내도 처음 응답을 돌려준다 |
| 조기 발송 방지 | Worker가 작업을 꺼낼 때도 예약 시각을 확인한다. 일찍 들어온 작업은 건너뛴다. 같은 jobId의 완료 기록이 남아 있으면 예약 시각의 등록이 무시되므로, Reconciler가 다시 등록한다(기본 설정에서 최대 약 75초 늦게 발송) |
| 취소 | `POST /v1/messages/:id/cancel`(대시보드는 `/v1/projects/:projectId/messages/:id/cancel`). 예약 시각 전에만 가능하고, 남은 Outbox 이벤트를 지우고 Delivery와 메시지를 `CANCELED`로 바꾼다. 그 밖에는 409 |
| 상태 | 별도 상태 없이 `PENDING`과 `scheduledAt`으로 판단한다. 목록 필터 `state=scheduled`, 통계는 `scheduled`로 따로 세고 진행 중에서 뺀다 |
| 화면 | 보내기 패널의 "나중에 보내기", 목록의 예약됨 표시와 예약 필터, 상세의 예약 시각과 예약 취소. 예약 중에는 2초 대신 예약 시각까지(최대 1분) 기다렸다 다시 읽는다 |

- 본문은 접수 시점의 스냅샷이라, 예약 뒤에 템플릿을 고쳐도 보낼 내용은 바뀌지 않습니다.
- 예약 시각 전에 채널을 끄거나 지우면 그 Delivery는 `CHANNEL_DISABLED`로 실패합니다.
- 통계는 접수 시각 기준이라, 예약 메시지는 접수한 구간에 잡힙니다.
- Reconciler는 예약을 기다리는 Delivery를 후보에서 뺍니다. 빼지 않으면 갱신되지 않는 예약 건이 매번 앞자리 100개를 차지해, 정말 유실된 발송을 찾지 못합니다. E2E에서 먼 예약 150건과 유실 1건으로 확인했고, 이 조건을 빼면 테스트가 실패합니다.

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
| 단위 | API Key별. 읽기(GET)와 쓰기(POST 등)는 따로 센다 |
| 방식 | Valkey의 토큰 버킷(Lua 스크립트 한 번 호출). 시각은 Valkey의 `TIME`을 써서 API 서버가 여러 대여도 같은 기준을 쓴다 |
| 설정 | `API_RATE_LIMIT_WRITE_PER_SEC`(기본 20), `API_RATE_LIMIT_READ_PER_SEC`(기본 100), `API_RATE_LIMIT_BURST_SECONDS`(기본 2, 버킷 크기 = 초당 한도 × 이 값). **기본값은 추정치**이니 실제 트래픽으로 조정한다 |
| 응답 헤더 | `x-ratelimit-limit`(버킷 크기), `x-ratelimit-remaining`, 거절될 때 `retry-after`(정수 초, 올림, 최소 1) |
| 순서 | 인증 → 한도 → 본문 검증 → 저장. 거절된 요청은 아무것도 저장하지 않고 Idempotency 기록에도 남지 않아, 기다린 뒤 같은 Idempotency-Key로 다시 보내면 정상 처리된다 |
| Valkey 장애 | 한도 확인을 건너뛰고 요청을 받는다(fail-open). 경고 로그는 10초에 한 번만 남긴다. API는 Valkey 없이도 뜬다 |

한계: 요청 수를 세고 `targets`의 수는 세지 않아, 한 요청이 최대 50개 Delivery를 만들 수 있습니다. 조직 단위 한도와 월 사용량 제한은 아직 없어서, 한 조직이 API Key를 여러 개 만들면 그만큼 더 보낼 수 있습니다(사용량 제한 항목에서 다룹니다). 대시보드(Clerk)에서 보내는 `/v1/projects/:projectId/messages`는 한도를 걸지 않았습니다.

SDK는 429의 `Retry-After`만큼 기다린 뒤 다시 보냅니다. `Retry-After`는 정수 초라서 실제 대기보다 길 수 있습니다(예: 50ms면 충분해도 1초).

## 월 발송 상한

조직마다 한 달에 접수할 수 있는 발송(Delivery) 수를 제한합니다. 넘으면 거절합니다.

```http
HTTP/1.1 403 Forbidden
{ "error": { "code": "USAGE_LIMIT_EXCEEDED", "message": "...", "details": { "limit": 10000, "used": 10000, "requested": 1, "resetsAt": "2027-01-01T00:00:00.000Z" } } }
```

| 항목 | 내용 |
|---|---|
| 세는 단위 | 접수한 Delivery 수. 메시지 하나에 대상이 셋이면 3, Batch는 받는 사람 수. 재시도는 같은 Delivery라 세지 않는다 |
| 기간 | UTC 기준 달. 다음 달 1일 0시(UTC)에 초기화된다. 조직의 시간대와 무관하다 |
| 상한 | `organization.monthly_delivery_limit`, 비어 있으면 `MONTHLY_DELIVERY_LIMIT`(기본 10000, **추정치**). 플랜별 값은 아직 없다 |
| 정확성 | 검사와 증가가 한 UPDATE이고 발송 접수와 같은 트랜잭션이라 동시 요청도 상한을 넘기지 못한다. 거절되거나 접수에 실패하면 센 수도 롤백된다 |
| 거절 | 아무것도 저장하지 않고 Idempotency-Key도 남기지 않는다. 상한이 풀린 뒤 같은 키로 다시 보낼 수 있다. 429가 아니라 403이라 SDK가 자동으로 다시 보내지 않는다 |
| 예약 | 접수한 달에 센다. 시각 전에 취소하면 접수한 달의 사용량에서 뺀다 |
| 조회 | `GET /v1/usage` → `{ period, used, limit, resetsAt }` |

한계:
- 같은 조직의 접수는 사용량 행에서 짧게 순서대로 처리됩니다. 한 조직의 초당 접수량이 매우 높아지면 이 행이 병목입니다.
- 예약을 다음 달 시각으로 잡아도 접수한 달에 셉니다.
- 발송이 최종 실패해도 돌려주지 않습니다(접수 기준).
- 대시보드의 사용량 표시는 아직 없습니다.

## 대량 발송 (`POST /v1/batches`)

한 채널로 같은 내용을 여러 사람에게 보냅니다. 받는 사람마다 Message 하나가 만들어지므로 발송 상태, 재시도, 이력은 기존 메시지와 같습니다.

```http
POST /v1/batches
{ "channelId": "...", "templateId": "...", "variables": { "plan": "pro" },
  "recipients": [{ "to": "a@example.com", "variables": { "name": "가" } }, ...] }
```

| 항목 | 내용 |
|---|---|
| 접수 | 요청과 Outbox 이벤트 하나만 저장하고 202로 답한다. 받는 사람은 최대 1000명, 요청 본문은 최대 2MB(API 전체에 적용) |
| 펼치기 | Worker가 100명씩 한 트랜잭션으로 Message + Delivery + Outbox 이벤트를 만든다. `expandedCount`가 진행 위치이고 `(batchId, batchIndex)` 유니크 키가 중복을 막아, 도중에 죽거나 같은 이벤트가 두 번 와도 정확히 N건이다 |
| 검증 | 채널, 이메일 주소, 템플릿 변수를 받는 사람 전원에 대해 접수 전에 검사한다. 하나라도 틀리면 전체를 거절한다(422, `recipients[i].variables.name` 경로, 최대 20개). 저장하지 않으므로 같은 Idempotency-Key로 고쳐서 다시 보낼 수 있다 |
| 템플릿 | 접수 시점의 원문을 Batch에 남기고 펼칠 때 치환한다. 이후에 템플릿을 고쳐도 내용은 바뀌지 않는다 |
| 상태 | `GET /v1/batches/:id`. 저장하지 않고 Message 상태를 세어 계산한다(`SCHEDULED`/`EXPANDING`/`PROCESSING`/`COMPLETED`/`COMPLETED_WITH_FAILURES`/`CANCELED`). 발송마다 Batch 행을 갱신하면 그 행에 쓰기가 몰리기 때문이다 |
| 예약 | `scheduledAt`이 되어야 펼친다(Outbox `availableAt`). 취소(`POST /v1/batches/:id/cancel`)는 예약 시각 전에만 되고, 그때는 Message가 아직 없다 |
| 요청 한도 | 대량 발송은 따로 센다(`API_RATE_LIMIT_BATCH_PER_SEC`, 기본 0.5). 1000건짜리 요청이 일반 쓰기 한도의 토큰 하나로 통과하지 않게 한다 |

한계:
- **대량 발송은 받는 사람이 있는 채널(Email, Telegram)만 받습니다.** Slack과 Discord는 채널 설정의 목적지 하나로만 가서 대량 발송이 일반 메시지 발송과 같아지므로 400으로 거절하고 `POST /v1/messages`를 쓰게 합니다. 캠페인은 이 채널로 보낼 수 있습니다(받는 사람 없이 채널로 **1건**, 사용량도 1건). `recipients`는 이메일에서만 필수이고, Telegram은 `to`가 없으면 채널의 `chatId`로 1건 갑니다. 빈 배열(`[]`)은 400이고, 이메일은 비어 있으면 400입니다. Slack DM(사용자 ID로 보내기)은 아직 지원하지 않습니다.
- **채널 하나, 본문 하나**의 요청입니다. 채널이 여럿이거나 사람마다 본문이 다르면 요청을 나눕니다.
- **발송 속도는 이 기능이 정하지 않습니다.** 접수와 펼치기는 빠르지만 실제 발송은 Provider별 Worker 동시성과 Rate Limit을 따릅니다. 큰 Batch가 같은 채널의 다른 발송과 큐를 나눠 쓰므로 그만큼 늦어집니다.
- 펼치는 사이에 채널이 꺼지거나 삭제되면 그 사람들의 Message는 `CHANNEL_UNAVAILABLE`로 실패해 남습니다. 채널을 다시 켠 뒤 메시지별 재시도로 보냅니다. Batch 단위 재시도는 아직 없습니다.
- 펼치기는 Outbox Dispatcher 안에서 실행됩니다. 큰 Batch를 펼치는 동안 다른 이벤트 처리가 잠시 늦어질 수 있습니다.
- 대시보드의 "대량 발송" 탭에서 받는 사람 목록(한 줄에 한 명, 템플릿이면 `to,name` 머리글의 CSV)을 붙여넣어 보내고, 목록과 상세에서 진행 상황을 봅니다. 대량 발송의 메시지는 "메시지" 탭 목록에서 빠집니다(`excludeBatch`). SDK는 `client.batches.create/get/cancel`로 호출합니다.

## 캠페인 (반복 발송)

정해진 일정마다 같은 받는 사람 목록에 보냅니다. 예정 시각마다 [대량 발송](#대량-발송-post-v1batches) 하나가 만들어지므로 발송, 재시도, 진행 상황은 대량 발송과 같습니다. 지금은 대시보드(`/v1/projects/:projectId/campaigns`, Clerk 인증)에서만 다룹니다. API Key용 엔드포인트와 SDK는 없습니다.

| 항목 | 내용 |
|---|---|
| 내용 | 채널, 본문 또는 템플릿, 기본 변수, 받는 사람(최대 1000명). 대량 발송과 같은 검증 규칙을 쓴다 |
| 일정 | 매일 / 매주(요일 선택) / 매월(N일)의 현지 `HH:MM`과 IANA 시간대(필수). cron 문자열은 받지 않아서 하루에 한 번보다 잦게는 정할 수 없다 |
| 서머타임 | 없는 시각(건너뛰는 시간)은 뒤의 시각으로 넘기고(02:30 → 03:30), 두 번 있는 시각은 첫 번째만 쓴다. 매월 31일처럼 없는 날은 그 달의 마지막 날 |
| 스케줄러 | 캠페인의 `nextRunAt`이 지난 것을 Worker가 `FOR UPDATE SKIP LOCKED`로 잡는다. 한 캠페인의 처리(실행 기록, 사용량 예약, Batch 생성, 다음 시각 갱신)는 한 트랜잭션이다. 여러 Worker와 재시작에서도 `(campaignId, occurrenceAt)` 유일 키로 같은 예정 시각을 한 번만 실행한다 |
| 놓친 실행 | 예정 시각에서 `CAMPAIGN_GRACE_MS`(기본 10분)가 지나도록 시작하지 못하면 `FAILED / MISSED`로 기록하고 보내지 않는다. Worker가 며칠 꺼져 있었으면 그 예정 시각마다 한 건씩 남는다 |
| 월 상한 | 받는 사람 수만큼 전부 예약되거나 아무것도 안 된다. 모자라면 `SKIPPED / USAGE_LIMIT_EXCEEDED`로 기록하고 스케줄은 이어진다. **건너뛴 실행은 상한이 채워져도 다시 보내지 않고**, 다음 예정 시각에 정상 동작한다 |
| 채널·템플릿 | 실행할 때 다시 검사한다. 채널이 꺼졌거나 템플릿 변수가 모자라면 그 실행만 `FAILED`(사유 포함)이고 스케줄은 이어진다 |
| 수정 | 다음 실행부터 반영된다. 수정하면 다음 실행 시각을 지금 기준으로 다시 계산하고, 이미 만든 Batch는 그대로다. 중지(`enabled: false`)하면 `nextRunAt`을 비운다 |
| 기록 | `GET .../campaigns/:id/runs`. 실행됨(`CREATED`, Batch 링크), 건너뜀(`SKIPPED`), 실패(`FAILED`)가 사유와 함께 남는다. 아침에 아무도 보지 않을 때의 실패를 알려면 이 기록을 봐야 한다 |

한계:
- **실패를 알려 주지 않습니다.** 실행 기록에 남을 뿐 알림(Webhook 이벤트 등)은 아직 없습니다.
- 받는 사람이 캠페인 안에 저장되어 있어 목록을 바꾸려면 캠페인을 수정해야 합니다(연락처 목록 기능은 없음).
- Worker는 10초(`CAMPAIGN_POLL_INTERVAL_MS`)마다 예정 시각을 확인합니다. 실행은 예정 시각보다 최대 그만큼 늦습니다.
- 수정하거나 다시 시작하면 다음 실행 시각을 지금 기준으로 다시 계산하므로, 그때까지 처리되지 않은 예정 시각은 `MISSED` 기록 없이 사라집니다. 평소에는 Worker 확인 주기(약 10초) 안이지만, Worker가 꺼져 있던 동안에 수정하면 그 기간 전체가 해당합니다.
- 캠페인을 삭제하면 실행 기록도 지워지고, 이미 만든 Batch는 남습니다.
- Worker에도 `MONTHLY_DELIVERY_LIMIT` 기본값이 필요합니다. API와 같은 값으로 두세요(조직별 상한은 DB 값이라 둘 다 같습니다).
- 대시보드 화면은 실제 Clerk 로그인 환경에서 눈으로 확인하지 못했습니다(타입 검사와 빌드, API e2e까지만 확인).

## SDK (`@notifyhub/sdk`)

`fetch`만 쓰고 의존성이 없는 TypeScript 클라이언트입니다. 아직 `private`이라 npm에 배포하지 않았습니다(배포 시 `@notifyhub/contracts`의 타입을 번들할지 정해야 합니다).

```ts
import { NotifyHub } from '@notifyhub/sdk';

const notifyhub = new NotifyHub({ apiKey: process.env.NOTIFYHUB_API_KEY!, baseUrl: 'https://api.example.com' });

const message = await notifyhub.messages.create(
  { text: '주문 1024가 접수됐습니다', targets: [{ channelId: '...' }], scheduledAt: new Date('2026-12-08T09:00:00+09:00') },
  { idempotencyKey: 'order-1024' }, // 생략하면 호출마다 새로 만든다
);
const detail = await notifyhub.messages.get(message.id);
```

| 항목 | 내용 |
|---|---|
| 메서드 | `messages.create / get / list / retry / cancel`, `batches.create / get / cancel` |
| 재시도 | `create`, `get`, `list`는 네트워크 오류와 500·502·503·504, 429를 다시 보낸다(기본 2회, 지수 백오프+지터). `create`는 재시도에도 **같은 Idempotency-Key**를 써서 한 번만 만들어진다. `retry`와 `cancel`은 두 번 보내면 일이 중복될 수 있어 429만 다시 보낸다 |
| Retry-After | 초 단위와 HTTP 날짜를 모두 읽고, 30초를 넘게 기다리라고 하면 기다리지 않고 오류로 알린다 |
| 오류 | API 오류는 `NotifyHubError`(`status`, `code`, `details`, `requestId`), 응답을 못 받으면 `NotifyHubConnectionError`(`timedOut`) |
| Webhook 검증 | `@notifyhub/sdk/webhook`의 `verifyWebhookSignature`, `parseWebhookEvent`. 본문 원문, 5분 허용 시각, 상수 시간 비교. Node.js 전용이라 클라이언트와 별도 경로로 나눴다 |

한계: 응답 타입은 `packages/sdk`에 따로 있어 `apps/web/src/lib/types.ts`와 중복입니다. 채널·템플릿·Webhook 등록 API는 SDK에 아직 없고, 메시지만 다룹니다.

## 로드맵

| Phase | 내용 | 상태 |
|---|---|---|
| 1. Foundation | 모노레포, API/Worker/Web, Prisma, Valkey, BullMQ, Clerk, 로컬 인프라 | ✅ |
| 2. Messaging Core | Organization/Project, API Key, Channel, Message/Delivery, Provider Adapter, Worker 발송, Transactional Outbox | ✅ |
| 3. Reliability | 재시도/백오프·Reconciler·Idempotency·수동 재시도·Rate Limit·Circuit Breaker·Webhook | ✅ |
| 4. Dashboard | 프로젝트·API Key·채널 관리·메시지 발송·이력·타임라인·템플릿·사용량 통계·Webhook 화면 | ✅ |
| 5. Advanced | 예약 발송(완료), SDK(완료), API 요청 한도(완료), 대량 발송(완료), 캠페인(완료), 사용량 제한(완료), 과금 | 🚧 |

Phase 3의 완료 기준은 "Valkey를 비우거나 Worker를 강제 종료해도 모든 Delivery가 종단 상태에 도달한다"이며, 장애 주입 테스트로 확인했습니다.

## 로컬 실행

요구 사항: Node.js 22+, pnpm 10, Docker 호환 런타임(Kiri 또는 Docker), Clerk 개발 인스턴스

```sh
pnpm install
cp .env.example .env        # Clerk 키를 채우고 ENCRYPTION_KEY는 `openssl rand -hex 32`로 생성한다
pnpm infra:up               # Valkey + PostgreSQL(localhost:5433)
pnpm db:migrate             # Prisma 마이그레이션
pnpm dev                    # api(:3000) · worker(:3001) · web(:5173)
```

API 문서(Swagger UI)는 `http://localhost:3000/docs`, OpenAPI JSON은 `/docs-json`에서 볼 수 있습니다. 요청 스키마는 `packages/contracts`의 zod 스키마에서 생성됩니다. `NODE_ENV=production`에서는 꺼지며 `SWAGGER_ENABLED=true|false`로 바꿀 수 있습니다.

| 명령 | 설명 |
|---|---|
| `pnpm build` / `pnpm typecheck` | 전체 빌드 / 타입 검사 |
| `pnpm test` | 단위 테스트 (`node:test`) |
| `pnpm e2e` | 빌드 후 장애 주입 E2E (전용 DB 준비 필요) |
| `pnpm check` / `pnpm check:fix` | Biome 린트·포맷 검사 / 자동 수정 |
| `pnpm infra:up` / `pnpm infra:down` | 로컬 인프라 시작 / 종료 |

환경 변수는 `.env.example`을 참고하세요. API와 Worker는 `@nestjs/config`의 `ConfigModule`로 루트 `.env`를 읽고, 이미 설정된 환경 변수가 있으면 그 값을 우선합니다. 환경 변수는 부팅 시 zod 스키마(`apps/*/src/config/env.ts`)로 검증하며, 필수 값이 없거나 형식이 틀리면 앱이 뜨지 않습니다. 코드에서는 타입이 붙은 `ConfigService`를 주입받아 읽습니다.
웹에서 쓰는 변수는 `PUBLIC_` 접두사만 브라우저에 노출됩니다.

**Kiri 사용 시**: `export PATH="$HOME/.kiri/bin:$PATH"`와 `export DOCKER_HOST="unix://$HOME/.kiri/run/docker.sock"`을 설정하세요.
`~/.docker/config.json`에 `credsStore: desktop`이 남아 있으면 이미지 pull이 실패하므로, 해당 줄을 제거하거나 `DOCKER_CONFIG`로 별도 설정 디렉터리를 지정합니다.
이미 다른 프로세스가 3000·3001 포트를 쓰고 있다면 `.env`의 `API_PORT`, `WORKER_HEALTH_PORT`, `PUBLIC_API_URL`을 함께 바꾸세요.
