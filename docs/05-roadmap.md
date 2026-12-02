# 개발 로드맵

각 Phase는 "동작하는 수직 슬라이스"로 끝나야 한다. 완료 기준을 충족하기 전에는 다음 Phase로 넘어가지 않는다.

## Phase 1. Foundation

- pnpm + Turborepo 모노레포, tsconfig strict, Biome(lint/format). 모듈 import 경계 규칙은 Phase 2에서 Biome 규칙 또는 별도 검사로 보강
- `apps/api` (NestJS, health 엔드포인트), `apps/worker` (standalone), `apps/web` (Rsbuild + React 19 + TanStack)
- `packages/database`: Prisma + Neon 연결(pooled/direct URL 분리), 첫 마이그레이션
- Valkey 연결 + BullMQ 기본 큐(ping 잡)
- Clerk 연동 (web 로그인 → API 토큰 검증)
- Kiri(Docker 호환 런타임) + Compose (Valkey, 로컬 PG 옵션), `.env.example`
- **완료 기준**: `pnpm dev`로 3개 앱이 뜨고, 로그인한 사용자가 API 호출, Worker가 테스트 잡 처리

## Phase 2. Messaging Core

- Organization/Member/Project, Clerk org 매핑
- API Key 발급/해시 저장/검증 Guard
- Channel CRUD(자격 증명 암호화)
- `POST /v1/messages` → Message/Delivery 저장 (이 단계에서는 Outbox 없이 단순 enqueue 허용 — Phase 3에서 교체)
- Provider Adapter 4종, DeliveryProcessor, DeliveryAttempt 기록
- **완료 기준**: API Key로 이메일/Slack 발송이 end-to-end 성공

> 주의: Phase 2의 임시 직접 enqueue는 기술 부채다. Outbox를 Phase 3 첫 작업으로 두고 테스트로 교체를 보장한다. (대안: 처음부터 Outbox 구현 — 비용이 크지 않으므로 **Phase 2부터 Outbox 포함을 권장**.)

## Phase 3. Reliability

- Transactional Outbox + Dispatcher
- Idempotency-Key
- Retry/Backoff, Timeout, Circuit Breaker, Provider Rate Limit
- Reconciler (큐/DB 불일치 복구), 수동 재시도 API
- Webhook Endpoint/Event/서명(HMAC)/재전송
- 장애 주입 테스트: Worker kill, Valkey flush, Provider 500/429/타임아웃
- **완료 기준**: Valkey를 비워도, Worker를 죽여도 모든 Delivery가 종단 상태에 도달

## Phase 4. Dashboard

- 조직/프로젝트/멤버 관리, 채널/템플릿 관리(Template 변수 렌더링)
- 메시지 발송/조회, Delivery·Attempt 타임라인
- 사용량 통계 (`GET /v1/analytics/usage`)

## Phase 5. Advanced

- 예약 발송 UI, 대량 발송, 캠페인, SDK(TypeScript 우선), 사용량 제한, 과금

## 열린 질문 (구현 전에 결정)

1. 재시도를 BullMQ 내장 vs 앱 관리(권장)로 할지 — `03-queue-outbox.md §2`
2. Tenant 격리를 Prisma extension으로 강제할지, 서비스 규약으로 둘지
3. Template 엔진 (Handlebars 등)과 채널별 렌더링 범위
4. Email `DELIVERED` 상태를 Resend webhook으로 받을지 (Phase 4 이후)
5. 로컬 개발 DB: Neon branch vs Docker PG
