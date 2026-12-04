# CLAUDE.md

# NotifyHub

## 1. 프로젝트 개요

NotifyHub는 Email, Slack, Discord, Telegram 등 여러 채널을 통합 관리하고 메시지를 발송할 수 있는 B2B Notification Gateway SaaS다.

개발자는 REST API와 SDK를 통해 메시지를 발송하고, 일반 비즈니스 사용자는 웹 대시보드에서 채널, 템플릿, 발송 내역 등을 관리할 수 있어야 한다.

초기에는 Modular Monolith 구조로 개발하되 API와 Worker는 독립적으로 실행하고 배포할 수 있도록 설계한다.

## 2. 기술 스택

### Backend

- Node.js
- TypeScript
- NestJS
- Prisma
- Neon PostgreSQL

### Queue / Cache

- Valkey
- BullMQ

### Authentication

- Clerk

### Frontend

- React 19
- TanStack Router
- TanStack Query

### Messaging Providers

- Email: Resend
- Slack: Webhook / Bot API
- Discord: Webhook / Bot API
- Telegram: Bot API

### Infrastructure

- Docker
- pnpm
- Turborepo
- S3 호환 스토리지

## 3. 핵심 아키텍처

전체 시스템은 다음 구성으로 설계한다.

- API: 사용자 요청, 인증, 권한, 데이터 저장
- Worker: 메시지 발송 및 비동기 작업 처리
- PostgreSQL: 영구 데이터 저장
- Valkey: BullMQ 작업 큐 및 캐시

API와 Worker는 동일한 도메인 및 비즈니스 로직을 공유하지만 독립적으로 실행할 수 있어야 한다.

### 메시지 발송 흐름

1. 클라이언트가 API에 메시지 발송 요청
2. API에서 API Key, 권한, Rate Limit 검증
3. PostgreSQL 트랜잭션으로 Message, Delivery, Outbox Event 저장
4. Outbox Dispatcher가 미처리 이벤트를 조회
5. BullMQ에 발송 작업 등록
6. Worker가 작업을 가져와 Provider Adapter 실행
7. 발송 결과 및 Delivery Attempt 저장
8. 필요하면 Webhook으로 사용자에게 결과 전달

외부 메시지 Provider 호출을 DB 트랜잭션 내부에서 실행하지 않는다.

### Queue 설계

Valkey + BullMQ를 비동기 작업 처리의 핵심으로 사용한다.

주요 작업:

- 메시지 발송
- 재시도
- 예약 발송
- 대량 발송
- Webhook 이벤트 전달

Queue와 Worker의 동시성은 Provider별 Rate Limit과 서비스 정책을 고려해 제어한다.

BullMQ의 재시도, 지연 작업, 동시성 제어 기능을 활용한다.

Valkey는 영구 데이터 저장소가 아니다. 메시지 원본, 발송 상태, 발송 시도 이력은 PostgreSQL에 저장한다.

## 4. 데이터 모델

초기 핵심 도메인:

- Organization
- OrganizationMember
- Project
- ApiKey
- Channel
- Template
- Message
- Delivery
- DeliveryAttempt
- WebhookEndpoint
- WebhookEvent
- IdempotencyKey
- OutboxEvent

### 주요 설계 원칙

- Organization 단위로 데이터를 격리한다.
- API Key는 원문을 저장하지 않고 해시하여 저장한다.
- Provider 인증 정보는 암호화하여 저장한다.
- Message는 사용자 요청 단위의 메시지다.
- Delivery는 특정 채널에 실제 발송하는 단위다.
- 하나의 Message가 여러 Delivery를 가질 수 있다.
- DeliveryAttempt는 각각의 발송 시도를 기록한다.
- 발송 이력을 덮어쓰지 않는다.
- 모든 주요 테이블은 Organization 또는 Project 소유 관계를 명확히 한다.

## 5. Provider Adapter

각 메시지 Provider는 공통 인터페이스를 구현한다.

```typescript
interface MessageProvider {
  send(input: SendMessageInput): Promise<SendMessageResult>;
}
```

초기 Provider:

- EmailProvider
- SlackProvider
- DiscordProvider
- TelegramProvider

Provider별 구현이 서로 의존하지 않도록 한다.

Provider 추가 시 기존 메시지 발송 로직을 수정하지 않고 확장할 수 있어야 한다.

## 6. 안정성 및 장애 대응

다음 항목은 핵심 설계 요구사항이다.

- API Idempotency
- Transactional Outbox
- BullMQ 재시도 및 지수 백오프
- Provider별 Rate Limit
- Worker 동시성 제어
- 발송 Timeout
- Circuit Breaker
- Delivery Attempt 이력
- 실패 작업 재처리
- Tenant 데이터 격리
- Webhook 재전송 및 실패 관리

외부 Provider에 대한 Exactly-once 발송은 보장할 수 없다는 점을 고려한다.

Provider에서 지원하는 Idempotency 기능을 활용하고, 중복 발송 가능성을 최소화한다.

Outbox Event는 DB 저장과 Queue 등록 사이의 장애를 복구하기 위한 용도로 사용한다.

BullMQ 작업이 유실되거나 Worker가 중단되는 상황을 고려해 PostgreSQL의 상태와 Queue 상태를 조정할 수 있는 복구 전략을 마련한다.

## 7. 모듈 구성

Backend는 도메인 중심으로 구성한다.

주요 API 모듈:

- AuthModule
- OrganizationModule
- ProjectModule
- ApiKeyModule
- MemberModule
- ChannelModule
- TemplateModule
- MessageModule
- DeliveryModule
- WebhookModule
- AnalyticsModule
- BillingModule

Worker 모듈:

- QueueModule
- OutboxModule
- MessageProcessor
- DeliveryProcessor
- RetryProcessor
- SchedulerProcessor
- WebhookProcessor
- ProviderModule

API와 Worker에서 필요한 도메인 로직은 공유하되 실행 환경에 종속되는 코드는 분리한다.

## 8. API 설계

초기 API 후보:

- POST /v1/messages
- GET /v1/messages
- GET /v1/messages/:id
- POST /v1/messages/:id/retry
- POST /v1/channels
- GET /v1/channels
- POST /v1/templates
- GET /v1/templates
- POST /v1/webhooks
- GET /v1/analytics/usage

REST API는 버전 관리한다.

요청 DTO 검증, 응답 형식, 에러 코드 규칙을 일관되게 유지한다.

## 9. 코드 작성 원칙

- TypeScript strict 모드 사용
- NestJS Dependency Injection 적극 활용
- Prisma를 기본 ORM으로 사용
- 불필요한 추상화와 과도한 디자인 패턴 지양
- 도메인 간 결합도 최소화
- Provider 구현과 비즈니스 로직 분리
- DTO와 도메인 모델 분리
- 환경 변수 및 Secret 관리 명확화
- 테스트 가능한 구조 유지
- 에러 처리 및 로깅 규칙 통일
- 코드 중복을 줄이되 지나친 공통화는 피한다.
- `if`, `for` 등 제어문은 한 줄이어도 항상 중괄호를 사용한다 (Biome `useBlockStatements`로 강제).
- 가독성을 위해 논리 단위(검증, 처리, 반환 등) 사이에 빈 줄을 넣는다. `return` 앞, 가드 `if` 앞뒤가 대표적이다.
- 린트와 포맷은 Biome를 사용하며, 변경 후 `pnpm check`를 통과해야 한다.

## 10. 프로젝트 디렉터리 구조

```text
apps/
  api/
  worker/
  web/

packages/
  database/
  contracts/
  provider-sdk/
  shared/

tests/
  unit/
  e2e/
```

각 애플리케이션은 독립적으로 실행할 수 있어야 한다.

테스트 코드는 앱과 패키지 안에 두지 않고 `tests/`에 모은다. 단위 테스트는 패키지의 공개 export를 대상으로 한다.

공통 타입, 스키마, 유틸리티는 packages에서 관리한다.

## 11. 개발 진행 순서

전체 기능을 한 번에 구현하지 않는다.

### Phase 1. Foundation

- Monorepo 구성
- NestJS API 구성
- React 앱 구성
- Prisma 및 Neon 연결
- Valkey 연결
- BullMQ 기본 설정
- Clerk 인증 연동
- Docker 개발 환경 구성

### Phase 2. Messaging Core

- Organization / Project
- API Key
- Channel
- Message / Delivery
- Provider Adapter
- 기본 메시지 발송
- Worker 처리

### Phase 3. Reliability

- Transactional Outbox
- Idempotency
- Retry / Backoff
- Provider Rate Limit
- Worker 복구
- Delivery Attempt
- Webhook

### Phase 4. Dashboard

- 조직 및 프로젝트 관리
- 채널 관리
- 템플릿 관리
- 메시지 발송 및 조회
- 발송 이력
- 사용량 통계

### Phase 5. Advanced

- 예약 발송
- 대량 발송
- 캠페인
- SDK
- 사용량 제한
- 과금 시스템

## 12. Claude Code 작업 지침

처음부터 전체 서비스를 구현하지 않는다.

첫 번째 작업에서는 다음 항목만 진행한다.

1. 프로젝트 전체 디렉터리 구조 설계
2. CLAUDE.md 및 아키텍처 문서 작성
3. 데이터베이스 ERD 및 Prisma Schema 설계
4. Message / Delivery 상태 전이 설계
5. API와 Worker의 책임 범위 정의
6. BullMQ Queue 및 Job 구조 설계
7. Transactional Outbox 처리 방식 설계
8. Provider Adapter 인터페이스 설계
9. 단계별 개발 로드맵 작성

설계 결과를 먼저 검토하고 개선한 후 실제 구현을 시작한다.

기술 선택에 대한 장단점과 트레이드오프를 설명한다.

불필요한 라이브러리나 복잡한 아키텍처를 추가하지 않는다.

기존 설계와 다른 방향을 제안할 경우 변경 이유와 기대 효과를 먼저 설명한다.
