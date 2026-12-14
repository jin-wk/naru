# CLAUDE.md

# Naru

## 1. 프로젝트 개요

Naru는 Email, Slack, Discord, Telegram 등 여러 채널을 통합 관리하고 메시지를 발송할 수 있는 B2B Notification Gateway SaaS다.

개발자는 REST API와 SDK를 통해 메시지를 발송하고, 일반 비즈니스 사용자는 웹 대시보드에서 채널, 템플릿, 발송 내역 등을 관리할 수 있어야 한다.

초기에는 Modular Monolith 구조로 개발하되 API와 Worker는 독립적으로 실행하고 배포할 수 있도록 설계한다.

## 2. 기술 스택

### Backend

- Node.js
- TypeScript
- NestJS
- Prisma
- PostgreSQL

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

- Email: Resend / SMTP
- Slack: Webhook / Bot API
- Discord: Webhook / Bot API
- Telegram: Bot API

### Infrastructure

- Docker
- pnpm
- Turborepo
- S3 호환 스토리지 (미구현)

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

Valkey + BullMQ를 비동기 작업 처리에 사용한다. 발송 큐는 Provider별로 나누고, Webhook 전달은 별도 큐를 쓴다.

Queue와 Worker의 동시성은 Provider별 Rate Limit과 서비스 정책을 고려해 제어한다.

발송 재시도와 예약 발송은 BullMQ의 재시도·지연 작업을 쓰지 않는다(`attempts: 1`). 다음 시각을 PostgreSQL의 Outbox `availableAt`에 저장해, Valkey가 비워져도 예정이 남게 한다. BullMQ 지연 작업은 Circuit Breaker가 발송을 잠시 미룰 때만 쓴다.

Valkey는 영구 데이터 저장소가 아니다. 메시지 원본, 발송 상태, 발송 시도 이력은 PostgreSQL에 저장한다.

큐와 Outbox의 상세 설계는 `docs/03-queue-outbox.md`를 따른다.

## 4. 데이터 모델

전체 모델은 `packages/database/prisma/schema.prisma`, 관계는 `docs/06-erd.md`를 기준으로 한다.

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

구현된 Provider는 `packages/providers`에 있다. Email은 Resend와 SMTP, 그 밖에 Slack, Discord, Telegram을 지원한다.

Provider별 구현이 서로 의존하지 않도록 한다.

Provider 추가 시 기존 메시지 발송 로직을 수정하지 않고 확장할 수 있어야 한다.

## 6. 안정성 및 장애 대응

다음 항목은 핵심 설계 요구사항이다.

- API Idempotency
- Transactional Outbox
- DB 기반 재시도 및 지수 백오프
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

API 모듈은 `apps/api/src`, Worker 모듈은 `apps/worker/src`의 도메인 폴더를 기준으로 한다.

멤버 초대·관리(MemberModule)와 과금(BillingModule)은 미구현이다.

API와 Worker에서 필요한 도메인 로직은 공유하되 실행 환경에 종속되는 코드는 분리한다.

## 8. API 설계

엔드포인트 목록은 `docs/implementation-notes.md`와 Swagger UI(`/docs`)를 기준으로 한다.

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
  providers/
  shared/
  sdk/

tests/
  unit/
  e2e/
```

각 애플리케이션은 독립적으로 실행할 수 있어야 한다.

테스트 코드는 앱과 패키지 안에 두지 않고 `tests/`에 모은다. 단위 테스트는 패키지의 공개 export를 대상으로 한다.

공통 타입, 스키마, 유틸리티는 packages에서 관리한다.

## 11. 개발 진행 상황

Phase 1(Foundation)부터 Phase 4(Dashboard)까지와 Phase 5의 예약 발송, 대량 발송, 캠페인, SDK, 사용량 제한은 구현되어 있다. 기능 목록은 `docs/07-features.md`를 참고한다.

남은 항목:

- API·Worker Dockerfile
- 멤버 초대·관리
- 과금 시스템
- S3 호환 스토리지
- SDK npm 배포

## 12. Claude Code 작업 지침

전체 기능을 한 번에 구현하지 않는다.

기술 선택에 대한 장단점과 트레이드오프를 설명한다.

불필요한 라이브러리나 복잡한 아키텍처를 추가하지 않는다.

기존 설계와 다른 방향을 제안할 경우 변경 이유와 기대 효과를 먼저 설명한다.
