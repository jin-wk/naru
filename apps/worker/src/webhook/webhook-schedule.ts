import { createWebhookEnqueueEvent, type Prisma } from '@notifyhub/database';
import { computeRetryDelayMs } from '@notifyhub/shared';

export interface ScheduledWebhook {
  id: string;
  organizationId: string;
  attemptCount: number;
  retryFloor: number;
  queueEpoch: number;
}

export interface WebhookRetryPolicy {
  maxAttempts: number;
  baseMs: number;
  maxMs: number;
}

export interface WebhookFailure {
  code: string;
  status?: number;
}

/**
 * 실패한 전달을 RETRY_WAIT 또는 FAILED로 전이한다. 2xx가 아니면 4xx도 재시도한다(수신 서버 배포 중일 수 있다).
 * 해당 시도가 여전히 SENDING일 때만 적용하며, 다른 쪽이 먼저 처리했으면 null이다.
 */
export async function applyWebhookFailure(
  tx: Prisma.TransactionClient,
  event: ScheduledWebhook,
  failure: WebhookFailure,
  policy: WebhookRetryPolicy,
): Promise<'RETRY_WAIT' | 'FAILED' | null> {
  const attemptsInCycle = event.attemptCount - event.retryFloor;
  const nextAttemptAt =
    attemptsInCycle < policy.maxAttempts
      ? new Date(
          Date.now() +
            computeRetryDelayMs({
              attempt: attemptsInCycle,
              baseMs: policy.baseMs,
              maxMs: policy.maxMs,
            }),
        )
      : null;
  const status = nextAttemptAt ? 'RETRY_WAIT' : 'FAILED';

  const { count } = await tx.webhookEvent.updateMany({
    where: { id: event.id, status: 'SENDING', attemptCount: event.attemptCount },
    data: {
      status,
      nextAttemptAt,
      lockedAt: null,
      lastError: failure.code,
      lastStatusCode: failure.status ?? null,
    },
  });

  if (count === 0) {
    return null;
  }

  if (nextAttemptAt) {
    await createWebhookEnqueueEvent(tx, event, nextAttemptAt);
  }

  return status;
}
