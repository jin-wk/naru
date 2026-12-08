import { z } from 'zod';

/** `.env`의 `KEY=` 는 빈 문자열로 읽히므로, 값이 없는 것으로 취급해 기본값과 선택 항목이 동작하게 한다. */
const emptyAsUndefined = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema);

const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

/** API가 부팅 시 검증하는 환경 변수. 하나라도 형식이 틀리면 서버가 뜨지 않는다. */
export const apiEnvSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'must be a 32-byte hex string'),
  // 없어도 부팅한다. 보호된 엔드포인트가 503 AUTH_NOT_CONFIGURED를 반환한다.
  CLERK_SECRET_KEY: emptyAsUndefined(z.string().optional()),
  // 요청 한도를 세는 데만 쓴다. 없거나 끊겨도 API는 한도 없이 계속 동작한다(fail-open).
  VALKEY_URL: emptyAsUndefined(z.url({ protocol: /^rediss?$/ }).default('redis://localhost:6380')),
  // API Key마다 초당 허용하는 요청 수. 쓰기(POST 등)와 읽기(GET)를 따로 센다. 기본값은 추정치다.
  API_RATE_LIMIT_WRITE_PER_SEC: emptyAsUndefined(z.coerce.number().positive().default(20)),
  API_RATE_LIMIT_READ_PER_SEC: emptyAsUndefined(z.coerce.number().positive().default(100)),
  // 대량 발송(POST /v1/batches)은 한 요청이 최대 1000건을 만들므로 따로, 훨씬 낮게 센다.
  API_RATE_LIMIT_BATCH_PER_SEC: emptyAsUndefined(z.coerce.number().positive().default(0.5)),
  // 조직의 월 발송(Delivery) 상한 기본값. 조직마다 organization.monthly_delivery_limit로 덮어쓴다. 추정치다.
  MONTHLY_DELIVERY_LIMIT: emptyAsUndefined(z.coerce.number().int().positive().default(10_000)),
  // 몇 초치 요청을 한꺼번에 받을지(버킷 크기 = 초당 한도 × 이 값)
  API_RATE_LIMIT_BURST_SECONDS: emptyAsUndefined(z.coerce.number().positive().default(2)),
  API_PORT: emptyAsUndefined(z.coerce.number().int().min(1).max(65535).default(3000)),
  WEB_ORIGIN: emptyAsUndefined(z.url().default('http://localhost:5173')),
  NODE_ENV: emptyAsUndefined(z.string().optional()),
  SWAGGER_ENABLED: emptyAsUndefined(flag.optional()),
  ALLOW_CUSTOM_WEBHOOK_HOSTS: emptyAsUndefined(flag.default(false)),
  // 로컬 개발용: Webhook의 http와 내부 주소를 허용한다. 운영에서는 켜지 않는다.
  ALLOW_PRIVATE_WEBHOOK_ENDPOINTS: emptyAsUndefined(flag.default(false)),
  // 로컬 개발용: SMTP의 내부 주소와 임의 포트를 허용한다. Worker와 같은 값을 쓴다.
  ALLOW_PRIVATE_SMTP_HOSTS: emptyAsUndefined(flag.default(false)),
});

export type ApiEnv = z.output<typeof apiEnvSchema>;
