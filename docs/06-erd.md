# ERD

```mermaid
erDiagram
  Organization ||--o{ OrganizationMember : has
  Organization ||--o{ Project : owns
  Project ||--o{ ApiKey : has
  Project ||--o{ Channel : has
  Project ||--o{ Template : has
  Project ||--o{ Message : has
  Project ||--o{ WebhookEndpoint : has
  Project ||--o{ IdempotencyKey : has
  Message ||--o{ Delivery : "1..N"
  Channel ||--o{ Delivery : "sends via"
  Delivery ||--o{ DeliveryAttempt : "append-only"
  WebhookEndpoint ||--o{ WebhookEvent : has
```

`OutboxEvent`는 FK 없이 `aggregateId`로 느슨하게 참조한다 (정리/파티셔닝이 쉽고 도메인 간 결합이 낮음).
모든 테이블은 `organizationId`를 직접 보유한다 (조인 없는 테넌트 필터링, 인덱스 선두 컬럼).

## 설계 메모 / 트레이드오프

- `organizationId` 비정규화: 쓰기 시 일관성 책임이 앱에 있으나, 격리 쿼리 단순화와 누락 검출(코드 리뷰/테스트)이 쉽다. DB 수준 강제가 필요하면 Postgres RLS를 후속 검토 (Neon pooler + Prisma와의 세션 변수 전달 이슈가 있어 초기에는 미채택).
- `Channel` 삭제는 soft delete(`deletedAt`): 과거 Delivery 이력의 FK 유지.
- `Message.body`는 렌더링 스냅샷: 템플릿이 나중에 바뀌어도 발송 이력은 불변.
- 대량 테이블(`DeliveryAttempt`, `OutboxEvent`, `WebhookEvent`)은 후속에 시간 파티셔닝/보존 기간 정책 필요.
