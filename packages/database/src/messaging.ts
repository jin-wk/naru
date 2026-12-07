// API와 Worker가 함께 쓰는 쓰기 경로. 같은 규칙을 두 곳에서 구현하지 않는다.
import {
  type ChannelType,
  type DeliveryEnqueuePayload,
  OUTBOX_EVENT_TYPES,
} from '@notifyhub/contracts';
import { deriveMessageStatus } from '@notifyhub/shared';
import type { Prisma } from './generated/client.js';

export interface EnqueueTarget {
  id: string;
  organizationId: string;
  attemptCount: number;
  queueEpoch: number;
  channel: { type: string };
}

/** 큐 등록은 Outbox를 거친다. 대기 시간(availableAt)이 DB에 있으므로 Valkey가 비워져도 예약이 남는다. */
export async function createEnqueueEvents(
  tx: Prisma.TransactionClient,
  deliveries: EnqueueTarget[],
  availableAt: Date = new Date(),
): Promise<void> {
  await tx.outboxEvent.createMany({
    data: deliveries.map((delivery) => {
      const payload: DeliveryEnqueuePayload = {
        deliveryId: delivery.id,
        organizationId: delivery.organizationId,
        channelType: delivery.channel.type as ChannelType,
        queueEpoch: delivery.queueEpoch,
        attemptCount: delivery.attemptCount,
      };

      return {
        organizationId: delivery.organizationId,
        type: OUTBOX_EVENT_TYPES.deliveryEnqueue,
        aggregateId: delivery.id,
        payload,
        availableAt,
      };
    }),
  });
}

export function createEnqueueEvent(
  tx: Prisma.TransactionClient,
  delivery: EnqueueTarget,
  availableAt: Date = new Date(),
): Promise<void> {
  return createEnqueueEvents(tx, [delivery], availableAt);
}

/**
 * Message 상태를 Delivery 상태들로부터 다시 계산해 저장한다.
 * 같은 Message의 Delivery들이 동시에 끝나도 마지막 계산이 정확하도록 Message 행을 잠근다.
 */
export async function refreshMessageStatus(
  tx: Prisma.TransactionClient,
  messageId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM message WHERE id = ${messageId} FOR UPDATE`;

  const deliveries = await tx.delivery.findMany({
    where: { messageId },
    select: { status: true },
  });

  await tx.message.update({
    where: { id: messageId },
    data: { status: deriveMessageStatus(deliveries.map((delivery) => delivery.status)) },
  });
}
