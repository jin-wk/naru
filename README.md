# Naru

Email, Slack, Discord, Telegram을 하나의 API로 묶는 **B2B 알림 게이트웨이**입니다.
개발자는 REST API와 SDK로 메시지를 보내고, 비즈니스 사용자는 웹 대시보드에서 채널·템플릿·발송 내역을 관리합니다.

이 프로젝트의 중심은 기능 수가 아니라 **"외부 서비스가 실패해도 메시지가 유실되거나 중복 발송되지 않게 하는 설계"** 입니다.

`NestJS` · `TypeScript` · `PostgreSQL(Prisma)` · `BullMQ(Valkey)` · `React 19` · `Clerk` · `pnpm + Turborepo`

## 화면

**개요**: 기간별 발송량, 성공률, 응답 시간, 채널 상태

![개요 대시보드](docs/images/overview.png)

**메시지 목록**: 메시지마다 어느 채널까지 전달됐는지 한눈에 확인

![메시지 목록](docs/images/messages.png)

**메시지 상세**: 하나의 메시지가 여러 채널로 나가고, 발송 시도가 채널별로 기록됩니다

![메시지 상세](docs/images/message-detail.png)

## 어떤 문제를 풀었나

알림 발송은 단순해 보이지만, 외부 Provider(Resend, Slack 등)는 언제든 실패하고 느려지고 중복될 수 있습니다.

| 문제 | 설계 |
|---|---|
| DB에는 저장됐는데 큐 등록 전에 서버가 죽는다 | **Transactional Outbox**: 메시지와 이벤트를 한 트랜잭션에 저장하고, Worker가 큐에 등록 |
| Valkey(큐)가 비워지거나 Worker가 죽는다 | PostgreSQL을 진실 원천으로 두고 **Reconciler**가 DB와 큐 상태를 주기적으로 대조·복구 |
| 클라이언트가 요청을 재시도한다 | `Idempotency-Key` + 요청 해시 비교, 같은 키에 다른 요청이면 409 |
| Provider가 일시 장애나 429를 반환한다 | 지수 백오프 + jitter 재시도, Provider별 Rate Limit·Timeout, **채널별 Circuit Breaker** |
| 여러 Worker가 같은 작업을 잡는다 | 조건부 UPDATE(`→ SENDING`)로 상태 전이를 원자화 |
| Exactly-once는 불가능하다 | at-least-once를 전제로, Provider가 idempotency key를 지원하면 전달해 중복을 최소화 |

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

- **API**는 인증·권한·Rate Limit·저장만 합니다. Provider를 호출하지 않고 큐에 직접 넣지도 않습니다.
- **Worker**가 Outbox → 큐 등록, 발송, 재시도, Webhook 전달을 맡습니다.
- 둘은 같은 도메인 코드를 공유하는 **Modular Monolith**이고, 독립적으로 실행·배포됩니다.
- 외부 Provider 호출은 **DB 트랜잭션 밖에서만** 실행합니다.

**Delivery 상태 전이**

```
PENDING → QUEUED → SENDING → SENT → (DELIVERED)
                      │  └─ 일시 실패 → RETRY_WAIT → QUEUED
                      └──── 영구 실패/재시도 소진 → FAILED ──(수동 재시도)→ PENDING
          (발송 전) 취소 → CANCELED
```

발송 이력은 덮어쓰지 않고 `DeliveryAttempt`에 append-only로 쌓습니다.

## 주요 기능

| 영역 | 내용 |
|---|---|
| 메시지 발송 | 여러 채널에 한 번에 발송, 템플릿 변수, 예약 발송(30일 이내)과 취소, 실패 건 수동 재시도 |
| 대량 발송 | 최대 1,000명에게 같은 내용 발송. 100명씩 나눠 펼치며 도중에 죽어도 정확히 N건 |
| 캠페인 | 매일·매주·매월 반복 발송. 사용자 시간대와 서머타임 처리, 놓친 실행은 실패로 기록, 월 상한에 걸리면 건너뛰고 다음 일정은 유지 |
| 신뢰성 | Outbox, Reconciler, Idempotency, 재시도·백오프, Rate Limit, Circuit Breaker |
| 고객 Webhook | HMAC 서명, 재시도·재전송, SSRF 방어 |
| 운영 제어 | API Key별 요청 한도(토큰 버킷), 조직별 월 발송 상한 |
| 대시보드 | 프로젝트·API Key·채널·템플릿 관리, 발송 이력과 시도 타임라인, 사용량 통계 |
| SDK | 의존성 없는 TypeScript 클라이언트. 재시도 시 같은 Idempotency-Key 재사용, Webhook 서명 검증 |

**보안**
- API Key는 해시(SHA-256)만 저장하고 timing-safe로 비교합니다.
- Provider 자격 증명은 AES-256-GCM으로 암호화해 저장하고, 키 회전을 지원합니다.
- 큐에는 `deliveryId`만 담아 Valkey에 민감 정보가 남지 않습니다.
- 모든 테이블이 `organizationId`를 직접 가져 조직 단위로 데이터를 격리합니다.

## 신뢰성을 어떻게 검증했나

실제 Provider 대신 로컬 HTTP sink를 두고, 장애를 일부러 주입하는 E2E(`pnpm e2e`, 99개 검사)로 확인했습니다. 완료 기준은 **"Valkey를 비우거나 Worker를 강제 종료해도 모든 Delivery가 종단 상태에 도달한다"** 입니다.

| 주입한 장애 | 결과 |
|---|---|
| 발송 중 Worker `SIGKILL` | `WORKER_LOST` 기록 후 재시도해 완료 |
| 큐에 있는 작업을 Valkey째 비움 | Reconciler가 재등록, 각 1회만 발송 |
| 같은 `Idempotency-Key`로 동시에 10번 요청 | 메시지 1건, 발송 1회 |
| 수동 재시도를 동시에 2번 | 한 건만 적용, 나머지는 409 |
| 대량 발송 펼치는 중 Worker `SIGKILL` | 도중에 죽어도 정확히 600건 |
| 같은 예정 시각에 Worker 2대 + 틱 반복 | 캠페인 실행 1회, Batch 1건 |
| 계속 실패하는 채널 | 그 채널만 차단하고 다른 채널은 정상 발송 |

단위 테스트(`pnpm test`)는 암호화, 상태 전이, 4개 Provider 어댑터의 요청 형식과 실패 분류, Circuit Breaker, Webhook 서명, SDK, 서머타임 일정 계산을 다룹니다.

전체 시나리오와 결과는 [구현 노트](docs/implementation-notes.md)에 있습니다.

## 기술 선택과 트레이드오프

| 영역 | 선택 | 이유 |
|---|---|---|
| Backend | NestJS, TypeScript(strict) | 모듈·DI로 도메인 경계를 강제 |
| DB | PostgreSQL, Prisma | 트랜잭션 Outbox에 적합. 타입 안전한 쿼리와 마이그레이션 |
| Queue | BullMQ + Valkey | 지연·재시도·동시성 내장. Valkey는 유실될 수 있어 영구 데이터는 PostgreSQL에만 저장 |
| Auth | Clerk | 인증 구현 비용 절감. 벤더 종속을 줄이려 Organization은 자체 테이블이 원천 |
| Frontend | React 19, TanStack Router/Query, Tailwind CSS | 라우팅과 서버 상태를 라이브러리에 위임 |
| Tooling | pnpm, Turborepo, Biome | 모노레포 빌드 캐시, 린트·포맷 단일화 |

의도적으로 하지 않은 것: 별도 `domain` 패키지나 Repository 계층, 이벤트 소싱, 마이크로서비스 분리. 초기에는 불필요한 복잡도라고 판단했습니다.

**Provider Adapter**는 단일 인터페이스로 격리해 새 Provider를 추가해도 발송 로직을 바꾸지 않습니다. 어댑터는 예외 대신 `retryable` 여부가 담긴 결과를 반환하고, Worker는 분기만 합니다.

```ts
interface MessageProvider {
  send(input: SendMessageInput): Promise<SendMessageResult>;
}

type SendMessageResult =
  | { ok: true; providerMessageId?: string }
  | { ok: false; retryable: boolean; code: string; message: string; retryAfterMs?: number };
```

## 한계와 앞으로

- 실제 서버 발송은 Email(Resend, SMTP)과 Slack만 확인했습니다. Discord와 Telegram은 로컬 서버로 요청 형식과 실패 분류만 확인했습니다.
- Slack DM, 멤버 초대, 과금(결제)은 아직 없습니다.
- Circuit Breaker 상태는 Worker 프로세스 메모리에 있어 Worker끼리 공유하지 않습니다.
- 기본 한도값(요청 한도, 월 상한)은 추정치라 실제 트래픽으로 조정해야 합니다.

더 자세한 한계는 [구현 노트](docs/implementation-notes.md)의 각 절 끝에 적어 두었습니다.

| Phase | 내용 | 상태 |
|---|---|---|
| 1. Foundation | 모노레포, API/Worker/Web, Prisma, Valkey, BullMQ, Clerk | ✅ |
| 2. Messaging Core | 조직·프로젝트, API Key, 채널, 발송, Provider Adapter, Outbox | ✅ |
| 3. Reliability | 재시도, Reconciler, Idempotency, Rate Limit, Circuit Breaker, Webhook | ✅ |
| 4. Dashboard | 관리 화면, 발송 이력, 템플릿, 사용량 통계 | ✅ |
| 5. Advanced | 예약, 대량 발송, 캠페인, SDK, 사용량 제한 ✅ / 과금 🚧 | 진행 중 |

## 저장소 구조

```text
apps/
  api/        NestJS HTTP API (인증, 프로젝트, API Key, 채널, 메시지, 캠페인, Outbox 기록)
  worker/     Outbox Dispatcher, Provider별 큐 컨슈머, Reconciler, 캠페인 스케줄러
  web/        React 19 대시보드
packages/
  database/   Prisma 스키마·마이그레이션, 대량 발송·사용량 접수 로직
  contracts/  zod 요청 스키마, 에러 코드, 큐·잡 타입
  providers/    MessageProvider 인터페이스 + 4개 어댑터(Email은 Resend·SMTP)
  shared/     암호화, 상태 전이, 일정 계산, 환경 변수 로더
  sdk/        고객용 TypeScript SDK
tests/
  unit/  e2e/ 단위 테스트와 장애 주입 E2E
```

## 로컬 실행

요구 사항: Node.js 22+, pnpm 10, Docker 호환 런타임, Clerk 개발 인스턴스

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
| `pnpm e2e` | 빌드 후 장애 주입 E2E (전용 DB 준비 필요, 방법은 `tests/e2e/reliability.mjs` 상단) |
| `pnpm check` / `pnpm check:fix` | Biome 린트·포맷 |

환경 변수는 `.env.example`을 참고하세요. 부팅 시 zod로 검증하며 필수 값이 없으면 앱이 뜨지 않습니다.
