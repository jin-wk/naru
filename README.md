# Naru

Email, Slack, Discord, Telegram으로 보내는 알림을 하나의 API로 처리하는 B2B 알림 게이트웨이입니다.
개발자는 REST API나 SDK로 메시지를 보내고, 비개발자는 웹 대시보드에서 채널과 템플릿, 발송 내역을 관리합니다.

## 왜 만들었나

기업에서는 개발 오류, 주문 접수, 문의 등록처럼 알림을 보내야 하는 상황이 많습니다. 그때마다 Email, Slack 연동을 따로 만들고 실패 처리를 반복하는 대신, 알림을 한곳에서 보낼 수 있는 서비스를 만들었습니다.

알림은 하나만 빠져도 문제가 되기 때문에, 외부 서비스나 서버에 장애가 나도 메시지가 유실되지 않도록 설계했습니다.

`NestJS` · `TypeScript` · `PostgreSQL(Prisma)` · `BullMQ(Valkey)` · `React 19` · `Clerk` · `pnpm + Turborepo`

## 화면

기간별 발송량과 성공률, 채널 상태를 보는 개요 화면입니다.

![개요 대시보드](docs/images/overview.png)

메시지마다 어느 채널까지 전달됐는지 목록에서 바로 확인할 수 있습니다.

![메시지 목록](docs/images/messages.png)

상세 화면에서는 채널별 발송 결과와 시도 기록을 볼 수 있습니다.

![메시지 상세](docs/images/message-detail.png)

그 밖에 예약 발송, 대량 발송, 반복 캠페인, 고객 Webhook, TypeScript SDK가 있습니다. 팀 조직을 만들어 사람을 초대할 수 있고, 관리자와 멤버의 권한이 나뉩니다. 자세한 내용은 [기능과 보안](docs/07-features.md)에 정리했습니다.

## 장애가 나면 어떻게 되나

메일이나 Slack 같은 외부 서비스는 언제든 실패하거나 느려질 수 있고, 서버가 중단될 수도 있습니다.

| 상황 | 대응 |
|---|---|
| DB에는 저장했는데 큐에 넣기 전에 서버가 죽는다 | 메시지와 "큐에 넣을 일"을 한 트랜잭션으로 저장하고, Worker가 나중에 큐에 넣습니다 (Transactional Outbox) |
| 발송하던 Worker가 죽는다 | '발송 중' 상태로 오래 남은 건을 찾아 다시 보냅니다 |
| 큐(Valkey) 데이터가 사라진다 | DB를 기준으로 빠진 작업을 다시 넣습니다 |
| 클라이언트가 같은 요청을 다시 보낸다 | `Idempotency-Key`가 같으면 처음 응답을 돌려줍니다 |
| Worker 여러 대가 같은 작업을 동시에 가져간다 | 상태를 '발송 중'으로 바꾸는 데 성공한 한 대만 보냅니다 |
| 외부 서비스가 잠깐 오류를 내거나 요청을 제한한다 | 간격을 늘려 가며 재시도합니다 |
| 특정 채널이 계속 실패한다 | 그 채널만 잠시 차단합니다 (Circuit Breaker) |

다만 중복 발송은 완전히 막을 수 없습니다. 보낸 직후, 결과를 저장하기 전에 Worker가 죽으면 보냈는지 알 수 없어서 다시 보냅니다. 알림이 누락되는 것보다 두 번 가는 편이 낫다고 판단했습니다. Resend처럼 중복 방지 키를 받는 서비스에는 키를 함께 보냅니다.

### 확인한 방법

실제 서비스 대신 로컬 테스트 서버를 두고, 일부러 장애를 일으키는 E2E 테스트(`pnpm e2e`, 110개 검사)를 만들었습니다.

- 발송 중에 Worker를 강제 종료해도 재시도해서 발송을 마칩니다.
- Valkey를 비워도 작업을 다시 등록하고, 각 메시지는 한 번만 나갑니다.
- 같은 `Idempotency-Key`로 동시에 10번 요청하면 메시지는 1건만 생깁니다.
- 600명 대량 발송 중에 Worker를 강제 종료해도 정확히 600건이 만들어집니다.
- Worker 2대가 같은 캠페인을 동시에 처리해도 한 번만 실행됩니다.

전체 시나리오는 [구현 노트](docs/implementation-notes.md)에 있습니다.

## 아키텍처

```mermaid
flowchart LR
  Client[SDK / REST client] -->|API Key| API
  Web[Web Dashboard<br/>React 19] -->|Clerk JWT| API
  API[API<br/>NestJS] -->|"1 tx: Message + Delivery + OutboxEvent"| PG[(PostgreSQL)]
  Worker[Worker<br/>NestJS standalone] -->|poll outbox| PG
  Worker -->|enqueue| Q[(Valkey<br/>BullMQ)]
  Q --> Worker
  Worker -->|Provider Adapter| P[Resend · SMTP · Slack · Discord · Telegram]
  Worker -->|attempts, status| PG
  Worker -->|signed webhook| Customer[Customer endpoint]
```

API는 요청을 검증하고 저장까지만 합니다. 큐에 넣고, 보내고, 재시도하는 일은 Worker가 합니다. 둘은 코드를 공유하지만 따로 실행할 수 있어서, 발송이 밀리면 Worker만 늘리면 됩니다.

발송 상태는 이렇게 바뀝니다.

```
PENDING → QUEUED → SENDING → SENT → (DELIVERED)
                      │  └─ 일시 실패 → RETRY_WAIT → QUEUED
                      └──── 영구 실패/재시도 소진 → FAILED ──(수동 재시도)→ PENDING
          (발송 전) 취소 → CANCELED
```

### 기술을 고른 이유

- 큐는 BullMQ를 썼습니다. 지연 작업과 재시도, 동시성 제어가 이미 있습니다. 대신 Valkey는 데이터를 잃을 수 있어서, 중요한 기록은 모두 PostgreSQL에 두고 둘을 맞추는 코드를 따로 만들어야 했습니다.
- 로그인, 팀 초대, 관리자 지정은 직접 만들지 않고 Clerk에 맡겼습니다. 프로젝트와 발송 내역은 우리 DB의 조직에 속하며, 조직에는 Clerk ID만 연결해 둡니다.
- 마이크로서비스나 Repository 계층은 만들지 않았습니다. 지금 규모에서는 불필요하게 복잡해진다고 판단했습니다.

새 채널은 아래 인터페이스를 구현해서 추가합니다. 실패를 예외로 던지지 않고 재시도할 수 있는지를 결과에 담아 돌려주기 때문에, Worker는 어떤 서비스인지 몰라도 됩니다.

```ts
interface MessageProvider {
  send(input: SendMessageInput): Promise<SendMessageResult>;
}

type SendMessageResult =
  | { ok: true; providerMessageId?: string }
  | { ok: false; retryable: boolean; code: string; message: string; retryAfterMs?: number };
```

## 로컬 실행

Node.js 22 이상, pnpm 12, Docker, Clerk 개발용 계정이 필요합니다.

팀 초대를 쓰려면 Clerk 대시보드에서 Organizations를 켜세요. 이때 개인 계정(Personal accounts)도 허용해야 합니다. 끄면 혼자 쓰던 개인 조직의 데이터를 볼 수 없습니다.

```sh
pnpm install
cp .env.example .env        # Clerk 키를 채우고 ENCRYPTION_KEY는 `openssl rand -hex 32`로 생성
pnpm infra:up               # Valkey + PostgreSQL(localhost:5433)
pnpm db:migrate             # Prisma 마이그레이션
pnpm dev                    # api(:3000) · worker(:3001) · web(:5173)
```

API 문서(Swagger UI)는 `http://localhost:3000/docs`에서 볼 수 있습니다.

| 명령 | 설명 |
|---|---|
| `pnpm build` / `pnpm typecheck` | 전체 빌드 / 타입 검사 |
| `pnpm test` | 단위 테스트 |
| `pnpm e2e` | 빌드 후 장애 주입 E2E (전용 DB 준비 필요, 방법은 `tests/e2e/run.ts` 상단) |
| `pnpm check` / `pnpm check:fix` | Biome 린트·포맷 |

## 컨테이너 이미지

`Dockerfile` 하나로 API, Worker, 마이그레이션 이미지를 만듭니다. `--target`으로 고르며, 저장소 루트에서 빌드합니다. 웹 대시보드는 정적 파일이라 이미지에 넣지 않았습니다(`pnpm build` 결과인 `apps/web/dist`).

```sh
docker build --target migrate -t naru-migrate .
docker build --target api -t naru-api .
docker build --target worker -t naru-worker .

docker run --rm --env-file prod.env naru-migrate           # 배포마다 앱보다 먼저 한 번
docker run -d --env-file prod.env -p 3000:3000 naru-api
docker run -d --env-file prod.env -p 3001:3001 naru-worker
```

- 환경 변수 이름은 `.env.example`과 같습니다. API와 Worker에는 `DATABASE_URL`, `VALKEY_URL`, `ENCRYPTION_KEY`가, 마이그레이션에는 `DIRECT_URL`이 필요합니다. 대시보드를 함께 쓰면 API에 Clerk 키와 `WEB_ORIGIN`도 넣습니다.
- 컨테이너 안의 `localhost`는 컨테이너 자신입니다. DB와 Valkey 주소를 그에 맞게 바꿔야 합니다.
- 이미지는 `NODE_ENV=production`이라 Swagger UI가 꺼져 있습니다. 켜려면 `SWAGGER_ENABLED=true`.
- 마이그레이션은 API 부팅에 넣지 않았습니다. 인스턴스가 여러 개면 동시에 실행되고, 재시작할 때마다 스키마가 바뀔 수 있습니다.

## 저장소 구조

```text
apps/
  api/         NestJS HTTP API
  worker/      큐 등록, 발송, 재시도, 캠페인 스케줄러
  web/         React 19 대시보드
packages/
  database/    Prisma 스키마와 마이그레이션
  contracts/   요청 스키마, 에러 코드, 큐 타입
  providers/   채널별 발송 어댑터
  shared/      암호화, 상태 전이, 일정 계산
  sdk/         고객용 TypeScript SDK
tests/         단위 테스트와 E2E
```

## 한계

- 실제 발송은 Email(Resend, SMTP)과 Slack만 확인했습니다. Discord와 Telegram은 로컬 서버로 요청 형식만 확인했습니다.
- Slack DM과 결제 기능은 없습니다.
- 계속 실패하는 채널을 차단하는 기능(Circuit Breaker)은 Worker마다 따로 동작합니다. 한 Worker가 차단해도 다른 Worker는 모릅니다.
- 요청 한도와 월 상한의 기본값은 추정치입니다.
