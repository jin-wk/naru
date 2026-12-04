import { createEnqueueEvent, type Prisma, publishDeliveryWebhooks } from '@notifyhub/database';
import { computeRetryDelayMs } from '@notifyhub/shared';

export interface ScheduledDelivery {
  id: string;
  organizationId: string;
  attemptCount: number;
  retryFloor: number;
  queueEpoch: number;
  channel: { type: string; maxAttempts: number };
}

export interface RetryPolicy {
  baseMs: number;
  maxMs: number;
}

export interface AttemptFailure {
  code: string;
  retryable: boolean;
  retryAfterMs?: number;
}

/**
 * 실패한 시도를 RETRY_WAIT(다음 시도 예약) 또는 FAILED로 전이한다.
 * 해당 시도가 여전히 SENDING일 때만 적용하며, 다른 쪽(Worker/Reconciler)이 먼저 처리했으면 null이다.
 */
export async function applyFailure(
  tx: Prisma.TransactionClient,
  delivery: ScheduledDelivery,
  failure: AttemptFailure,
  policy: RetryPolicy,
): Promise<'RETRY_WAIT' | 'FAILED' | null> {
  // 수동 재시도를 하면 예산이 새로 시작되므로, 마지막 수동 재시도 이후의 시도 횟수로 판단한다.
  const attemptsInCycle = delivery.attemptCount - delivery.retryFloor;
  const retry = failure.retryable && attemptsInCycle < delivery.channel.maxAttempts;
  const nextAttemptAt = retry
    ? new Date(
        Date.now() +
          computeRetryDelayMs({
            attempt: attemptsInCycle,
            baseMs: policy.baseMs,
            maxMs: policy.maxMs,
            retryAfterMs: failure.retryAfterMs,
          }),
      )
    : null;
  const status = retry ? 'RETRY_WAIT' : 'FAILED';

  const { count } = await tx.delivery.updateMany({
    where: { id: delivery.id, status: 'SENDING', attemptCount: delivery.attemptCount },
    data: { status, nextAttemptAt, lastErrorCode: failure.code, lockedAt: null },
  });

  if (count === 0) {
    return null;
  }

  if (nextAttemptAt) {
    await createEnqueueEvent(tx, delivery, nextAttemptAt);
  } else {
    // 최종 실패만 알린다. 자동 재시도 중에는 보내지 않는다.
    await publishDeliveryWebhooks(tx, delivery.id, 'delivery.failed');
  }

  return status;
}
