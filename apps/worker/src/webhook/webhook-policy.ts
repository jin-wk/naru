import type { ConfigService } from '@nestjs/config';
import type { WorkerEnv } from '../config/env.js';
import type { WebhookRetryPolicy } from './webhook-schedule.js';

export function webhookRetryPolicy(config: ConfigService<WorkerEnv, true>): WebhookRetryPolicy {
  return {
    maxAttempts: config.get('WEBHOOK_MAX_ATTEMPTS', { infer: true }),
    baseMs: config.get('WEBHOOK_RETRY_BASE_MS', { infer: true }),
    maxMs: config.get('WEBHOOK_RETRY_MAX_MS', { infer: true }),
  };
}
