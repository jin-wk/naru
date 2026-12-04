import {
  type ChannelType,
  type DeliveryEnqueuePayload,
  OUTBOX_EVENT_TYPES,
} from '@notifyhub/contracts';
import type { Prisma } from '@notifyhub/database';
import { computeRetryDelayMs } from '@notifyhub/shared';

export interface ScheduledDelivery {
  id: string;
  organizationId: string;
  attemptCount: number;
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

/** 큐 등록은 Outbox를 거친다. 대기 시간(availableAt)이 DB에 있으므로 Valkey가 비워져도 예약이 남는다. */
export async function createEnqueueEvent(
  tx: Prisma.TransactionClient,
  delivery: ScheduledDelivery,
  availableAt: Date,
): Promise<void> {
  const payload: DeliveryEnqueuePayload = {
    deliveryId: delivery.id,
    organizationId: delivery.organizationId,
    channelType: delivery.channel.type as ChannelType,
    queueEpoch: delivery.queueEpoch,
    attemptCount: delivery.attemptCount,
  };

  await tx.outboxEvent.create({
    data: {
      organizationId: delivery.organizationId,
      type: OUTBOX_EVENT_TYPES.deliveryEnqueue,
      aggregateId: delivery.id,
      payload,
      availableAt,
    },
  });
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
  const retry = failure.retryable && delivery.attemptCount < delivery.channel.maxAttempts;
  const nextAttemptAt = retry
    ? new Date(
        Date.now() +
          computeRetryDelayMs({
            attempt: delivery.attemptCount,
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
  }

  return status;
}
