# ERD

```mermaid
erDiagram
  Organization ||--o{ OrganizationMember : has
  Organization ||--o{ Project : owns
  Organization ||--o{ UsageCounter : "월별 발송량"
  Organization ||--o{ Campaign : owns
  Project ||--o{ ApiKey : has
  Project ||--o{ Channel : has
  Project ||--o{ Template : has
  Project ||--o{ Message : has
  Project ||--o{ Batch : has
  Project ||--o{ Campaign : has
  Project ||--o{ WebhookEndpoint : has
  Project ||--o{ IdempotencyKey : has
  Message ||--o{ Delivery : "1..N"
  Channel ||--o{ Delivery : "sends via"
  Delivery ||--o{ DeliveryAttempt : "시도 기록"
  Batch ||--o{ Message : "받는 사람마다"
  Campaign ||--o{ CampaignRun : "예정 시각마다"
  Batch |o--o{ CampaignRun : "만들어진 발송"
  WebhookEndpoint ||--o{ WebhookEvent : has
```

`OutboxEvent`는 외래 키 없이 `aggregateId`로만 가리킵니다. 그래서 다른 테이블과 상관없이 지울 수 있습니다.

## 설계 메모

- 대부분의 테이블이 `organizationId`를 직접 가집니다. 조인 없이 조직별로 거를 수 있지만, 저장할 때 맞게 넣는 책임은 코드에 있습니다.
- 프로젝트, 채널, Webhook 주소는 지워도 행을 남깁니다(`deletedAt`). 과거 발송 이력이 참조하기 때문입니다.
- `Message.body`에는 접수 시점에 완성한 본문을 저장합니다. 템플릿을 고쳐도 이력은 그대로입니다.
- `DeliveryAttempt`와 `WebhookEvent`는 계속 쌓입니다. 보존 기간 정책은 아직 없습니다.
