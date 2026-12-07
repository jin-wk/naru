# NotifyHub 아키텍처

## 1. 디렉터리 구조

```text
notifyhub/
├─ apps/
│  ├─ api/                    # NestJS HTTP API (인증, 권한, 저장, Outbox 기록)
│  │  └─ src/
│  │     ├─ main.ts
│  │     ├─ app.module.ts
│  │     ├─ common/           # guards, filters, interceptors, 에러 코드
│  │     └─ modules/
│  │        ├─ auth/ organization/ project/ api-key/ member/
│  │        ├─ channel/ template/ message/ delivery/
│  │        ├─ webhook/ analytics/ billing/
│  ├─ worker/                 # NestJS standalone (HTTP 없음, health 포트만)
│  │  └─ src/
│  │     ├─ main.ts
│  │     ├─ queue/            # QueueModule (BullMQ 연결/큐 정의)
│  │     ├─ outbox/           # OutboxDispatcher, Reconciler
│  │     ├─ processors/       # message, delivery, retry, scheduler, webhook
│  │     └─ providers/        # ProviderModule (adapter 등록)
│  └─ web/                    # React 19 + TanStack Router/Query
├─ packages/
│  ├─ database/               # Prisma schema, client, 트랜잭션 헬퍼, 마이그레이션
│  ├─ contracts/              # API DTO 스키마(zod), 에러 코드, 큐/잡 payload 타입
│  ├─ provider-sdk/           # MessageProvider 인터페이스 + 4개 어댑터
│  └─ shared/                 # 상태 전이 함수, 암호화, 로거, 유틸
├─ docs/
├─ docker-compose.yml         # postgres(dev 대체용), valkey
├─ turbo.json / pnpm-workspace.yaml / tsconfig.base.json
```

### 의존 방향 (단방향)

`apps/*` → `packages/provider-sdk`, `packages/database`, `packages/contracts`, `packages/shared`
`provider-sdk` → `contracts`, `shared` 만. `database`는 어떤 앱도 import하지 않음. 어댑터끼리 import 금지.

### 도메인 로직 공유 방식 (트레이드오프)

- 선택: 도메인 로직(상태 전이, 발송 오케스트레이션)은 `packages/shared`의 **순수 함수**로, DB 접근은 `packages/database`의 Prisma 클라이언트를 직접 사용한다.
- 별도 `domain` 패키지나 Repository 계층은 만들지 않는다 (CLAUDE.md §9 "과도한 추상화 지양").
- 단점: Prisma 쿼리가 앱 곳곳에 흩어질 수 있음 → 쓰기 경로(Message 생성, 상태 전이)만 `packages/database`의 함수로 모아 API/Worker가 같은 코드를 쓰게 한다.

## 2. API와 Worker의 책임

| 구분          | API                                                    | Worker                                                 |
| ------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| 실행          | HTTP 서버 (수평 확장)                                  | BullMQ 컨슈머 + Outbox Dispatcher + Reconciler         |
| 인증/권한     | Clerk(대시보드), API Key(SDK) 검증, RBAC               | 없음 (잡 payload의 organizationId를 신뢰, DB로 재검증) |
| Rate Limit    | 요청 단위(API Key별, Valkey 토큰 버킷)                 | Provider별 발송 Rate Limit / 동시성                    |
| 쓰기          | Message/Delivery/OutboxEvent/Idempotency 트랜잭션 저장 | DeliveryAttempt, Delivery/Message 상태, WebhookEvent   |
| 큐            | **등록하지 않음** (Outbox만 기록)                      | Outbox → BullMQ 등록, 잡 소비                          |
| Provider 호출 | 절대 하지 않음                                         | 유일하게 호출                                          |

API가 BullMQ에 직접 enqueue하지 않는 이유: DB 커밋과 큐 등록의 이중 쓰기 문제를 없애기 위해 Outbox로 단일화한다. 비용은 발송 지연(Dispatcher 폴링 주기, 약 수백 ms)이며, 이는 알림 게이트웨이에서 허용 가능하다.

API는 Valkey에 **약하게** 의존한다. 요청 한도를 세는 데만 쓰고, 큐에는 여전히 직접 접근하지 않는다. Valkey가 끊기면 한도 확인을 건너뛰고 요청을 받는다(fail-open). 한도는 보호 장치이므로, 장애 때 발송 접수까지 막는 것보다 한도 없이 받는 쪽이 낫다고 판단했다. 대가는 그 동안 한 API Key가 한도를 넘어 보낼 수 있다는 점이다. 접수된 요청은 DB에 먼저 저장되고 Worker의 Provider 한도가 뒤에서 속도를 조절하므로, 피해는 큐 적체로 제한된다.

## 3. 기술 선택 트레이드오프

| 선택                               | 장점                                     | 단점/주의                                                                                  |
| ---------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------ |
| Modular Monolith                   | 초기 속도, 단일 배포 단위, 트랜잭션 용이 | 모듈 경계를 규율로 지켜야 함 (import 규칙 lint)                                            |
| BullMQ + Valkey                    | 재시도/지연/동시성/Rate Limit 내장       | Valkey 유실 가능 → PG가 진실 원천, Reconciler 필수                                         |
| Prisma                             | 타입 안전, 마이그레이션                  | `SELECT ... FOR UPDATE SKIP LOCKED`는 `$queryRaw` 필요                                     |
| Neon                               | 서버리스, 브랜치                         | 커넥션 수 제한 → pooled URL(런타임) / direct URL(마이그레이션) 분리, Worker 커넥션 풀 작게 |
| Clerk                              | 인증 구현 비용 절감                      | 벤더 종속. Organization은 자체 테이블이 원천이고 Clerk ID는 매핑만 한다                    |
| Outbox 폴링 (LISTEN/NOTIFY 미사용) | 단순, Neon pooler와 호환                 | 폴링 지연. 필요 시 폴링 주기 단축                                                          |

## 4. 멀티테넌시 / 보안

- 모든 쿼리는 `organizationId` 조건 필수. 서비스 계층에서 `TenantContext`로 강제하고, 누락 방지를 위해 Prisma Client extension으로 organizationId 자동 주입을 검토한다 (구현 단계에서 결정).
- API Key: `nh_live_<prefix>_<secret>` 형식, DB에는 `prefix`(조회용)와 `SHA-256(secret)` 해시만 저장. 비교는 timing-safe.
- Provider 자격 증명: AES-256-GCM 앱 레벨 암호화(`packages/shared`), 키는 환경 변수/Secret, `keyVersion` 컬럼으로 회전 지원.
- 로그에 자격 증명/메시지 본문 전체를 남기지 않는다.

## 5. 에러 코드 / 응답 규칙

```json
{
  "error": {
    "code": "MESSAGE_VALIDATION_FAILED",
    "message": "...",
    "details": [],
    "requestId": "req_..."
  }
}
```

- 코드는 `contracts` 패키지의 enum 하나로 관리. HTTP 상태는 코드에서 파생.
- 목록 API는 cursor 기반 페이지네이션(`?cursor=&limit=`).
