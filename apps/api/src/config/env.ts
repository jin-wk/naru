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
  API_PORT: emptyAsUndefined(z.coerce.number().int().min(1).max(65535).default(3000)),
  WEB_ORIGIN: emptyAsUndefined(z.url().default('http://localhost:5173')),
  NODE_ENV: emptyAsUndefined(z.string().optional()),
  SWAGGER_ENABLED: emptyAsUndefined(flag.optional()),
  ALLOW_CUSTOM_WEBHOOK_HOSTS: emptyAsUndefined(flag.default(false)),
  // 로컬 개발용: Webhook의 http와 내부 주소를 허용한다. 운영에서는 켜지 않는다.
  ALLOW_PRIVATE_WEBHOOK_ENDPOINTS: emptyAsUndefined(flag.default(false)),
});

export type ApiEnv = z.output<typeof apiEnvSchema>;
