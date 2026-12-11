# ERD

```mermaid
erDiagram
  Organization ||--o{ OrganizationMember : has
  Organization ||--o{ Project : owns
  Organization ||--o{ UsageCounter : "월별 발송량"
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

`OutboxEvent`는 외래 키 없이 `aggregateId`로만 가리킨다. 지우기 쉽고 다른 테이블에 묶이지 않는다.

## 설계 메모

- 대부분의 테이블이 `organizationId`를 직접 가진다. 조인 없이 조직별로 거를 수 있지만, 저장할 때 맞게 넣는 책임은 코드에 있다.
- 프로젝트, 채널, Webhook 주소는 지워도 행을 남긴다(`deletedAt`). 과거 발송 이력이 가리키기 때문이다.
- `Message.body`에는 접수 시점에 완성한 본문을 저장한다. 템플릿을 고쳐도 이력은 그대로다.
- `DeliveryAttempt`와 `WebhookEvent`는 계속 쌓인다. 보존 기간 정책은 아직 없다.
