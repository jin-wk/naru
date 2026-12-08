import { z } from 'zod';

/** `.env`의 `KEY=` 는 빈 문자열로 읽히므로, 값이 없는 것으로 취급해 기본값과 선택 항목이 동작하게 한다. */
const emptyAsUndefined = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema);

const positiveInt = (fallback: number) =>
  emptyAsUndefined(z.coerce.number().int().min(1).default(fallback));

const optionalUrl = emptyAsUndefined(z.url({ protocol: /^https?$/ }).optional());

/** Worker가 부팅 시 검증하는 환경 변수. 하나라도 형식이 틀리면 프로세스가 뜨지 않는다. */
export const workerEnvSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  // 암호화 모듈(packages/shared)이 사용 시점에 읽는 값이지만, 형식은 여기서 부팅 시 확인한다.
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'must be a 32-byte hex string'),
  VALKEY_URL: emptyAsUndefined(z.url({ protocol: /^rediss?$/ }).default('redis://localhost:6380')),
  WORKER_HEALTH_PORT: positiveInt(3001),
  SEND_TIMEOUT_MS: positiveInt(10_000),
  DELIVERY_CONCURRENCY: positiveInt(5),
  // 재시도: base * 2^(n-1), 최대 max. 총 시도 횟수는 채널의 maxAttempts
  RETRY_BASE_MS: positiveInt(5_000),
  RETRY_MAX_MS: positiveInt(15 * 60_000),
  // Provider 큐별 초당 발송 한도. 같은 Valkey를 쓰는 모든 Worker가 공유한다.
  RATE_LIMIT_EMAIL_PER_SEC: positiveInt(2),
  RATE_LIMIT_SLACK_PER_SEC: positiveInt(10),
  RATE_LIMIT_DISCORD_PER_SEC: positiveInt(10),
  RATE_LIMIT_TELEGRAM_PER_SEC: positiveInt(25),
  // 채널별 Circuit Breaker. 연속 실패 횟수, 차단 시간, 차단된 작업을 미루는 최대 간격
  CIRCUIT_FAILURE_THRESHOLD: positiveInt(5),
  CIRCUIT_OPEN_MS: positiveInt(30_000),
  CIRCUIT_MAX_DEFER_MS: positiveInt(5 * 60_000),
  // 고객 Webhook. 총 시도 횟수와 지수 백오프(base * 2^(n-1), 최대 max)
  WEBHOOK_CONCURRENCY: positiveInt(5),
  WEBHOOK_TIMEOUT_MS: positiveInt(10_000),
  WEBHOOK_MAX_ATTEMPTS: positiveInt(8),
  WEBHOOK_RETRY_BASE_MS: positiveInt(30_000),
  WEBHOOK_RETRY_MAX_MS: positiveInt(32 * 60_000),
  // 반복 발송(캠페인). 예정 시각에서 이 시간이 지나도록 시작하지 못하면 놓친 것으로 기록한다.
  CAMPAIGN_POLL_INTERVAL_MS: positiveInt(10_000),
  CAMPAIGN_GRACE_MS: positiveInt(10 * 60_000),
  // 조직의 월 발송(Delivery) 상한 기본값. API와 같은 값을 써야 한다. 조직마다 organization.monthly_delivery_limit로 덮어쓴다.
  MONTHLY_DELIVERY_LIMIT: emptyAsUndefined(z.coerce.number().int().positive().default(10_000)),
  // 로컬 개발용: Webhook의 http와 내부 주소를 허용한다. 운영에서는 켜지 않는다.
  ALLOW_PRIVATE_WEBHOOK_ENDPOINTS: emptyAsUndefined(
    z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
  ),
  // 로컬 개발용: SMTP의 내부 주소, 임의 포트, 평문 접속을 허용한다. 운영에서는 켜지 않는다.
  ALLOW_PRIVATE_SMTP_HOSTS: emptyAsUndefined(
    z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
  ),
  // Reconciler. SENDING_STALE_MS는 SEND_TIMEOUT_MS보다 커야 한다.
  RECONCILE_INTERVAL_MS: positiveInt(15_000),
  SENDING_STALE_MS: positiveInt(60_000),
  QUEUED_STALE_MS: positiveInt(60_000),
  // Outbox Dispatcher가 PROCESSING으로 잡은 채 죽은 이벤트를 되돌리는 기준. 대량 발송 펼치기처럼 오래 걸리는 처리보다 길어야 한다.
  OUTBOX_STALE_PROCESSING_MS: positiveInt(120_000),
  // Provider API 기본 주소 재정의(테스트용 mock 서버)
  RESEND_BASE_URL: optionalUrl,
  SLACK_API_BASE_URL: optionalUrl,
  DISCORD_API_BASE_URL: optionalUrl,
  TELEGRAM_API_BASE_URL: optionalUrl,
});

export type WorkerEnv = z.output<typeof workerEnvSchema>;
