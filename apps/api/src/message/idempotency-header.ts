import { idempotencyKeySchema } from '@notifyhub/contracts';
import { AppException } from '../common/app-exception.js';

export const IDEMPOTENCY_API_HEADER = {
  name: 'Idempotency-Key',
  required: false,
  description: '같은 키의 재요청은 24시간 동안 처음 응답을 그대로 돌려준다',
};

export function parseIdempotencyKey(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  const parsed = idempotencyKeySchema.safeParse(value);

  if (!parsed.success) {
    throw AppException.validation('Invalid Idempotency-Key header', parsed.error.issues);
  }

  return parsed.data;
}
