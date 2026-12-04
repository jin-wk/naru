// 고객 Webhook 이벤트의 쓰기 경로. API(수동 재전송)와 Worker(생성, 재시도)가 함께 쓴다.
import {
  OUTBOX_EVENT_TYPES,
  type WebhookEnqueuePayload,
  type WebhookEventType,
} from '@notifyhub/contracts';
import type { Prisma } from './generated/client.js';

export interface WebhookEnqueueTarget {
  id: string;
  organizationId: string;
  attemptCount: number;
  queueEpoch: number;
}

export async function createWebhookEnqueueEvent(
  tx: Prisma.TransactionClient,
  event: WebhookEnqueueTarget,
  availableAt: Date = new Date(),
): Promise<void> {
  const payload: WebhookEnqueuePayload = {
    webhookEventId: event.id,
    organizationId: event.organizationId,
    queueEpoch: event.queueEpoch,
    attemptCount: event.attemptCount,
  };

  await tx.outboxEvent.create({
    data: {
      organizationId: event.organizationId,
      type: OUTBOX_EVENT_TYPES.webhookDeliver,
      aggregateId: event.id,
      payload,
      availableAt,
    },
  });
}

/**
 * Delivery의 결과를 구독 중인 엔드포인트마다 이벤트로 남긴다.
 * 상태 전이에 성공한 트랜잭션 안에서만 호출해야 전이 한 번에 이벤트 한 번이 보장된다.
 * 본문과 수신자는 담지 않는다.
 */
export async function publishDeliveryWebhooks(
  tx: Prisma.TransactionClient,
  deliveryId: string,
  eventType: WebhookEventType,
): Promise<void> {
  const delivery = await tx.delivery.findUniqueOrThrow({
    where: { id: deliveryId },
    include: { channel: { select: { type: true, projectId: true } } },
  });

  const endpoints = await tx.webhookEndpoint.findMany({
    where: {
      organizationId: delivery.organizationId,
      projectId: delivery.channel.projectId,
      enabled: true,
      deletedAt: null,
      events: { has: eventType },
    },
    select: { id: true },
  });

  for (const endpoint of endpoints) {
    const event = await tx.webhookEvent.create({
      data: {
        organizationId: delivery.organizationId,
        endpointId: endpoint.id,
        eventType,
        payload: {
          messageId: delivery.messageId,
          deliveryId: delivery.id,
          channelId: delivery.channelId,
          channelType: delivery.channel.type,
          attemptCount: delivery.attemptCount,
          errorCode: delivery.lastErrorCode,
        },
      },
    });

    await createWebhookEnqueueEvent(tx, event);
  }
}
