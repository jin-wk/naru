export type ChannelType = 'EMAIL' | 'SLACK' | 'DISCORD' | 'TELEGRAM';

export const QUEUE_NAMES = {
  deliveryEmail: 'delivery.email',
  deliverySlack: 'delivery.slack',
  deliveryDiscord: 'delivery.discord',
  deliveryTelegram: 'delivery.telegram',
} as const;

/** Provider별로 큐를 분리해 한 Provider의 장애가 다른 Provider를 막지 않게 한다. */
export const DELIVERY_QUEUE_BY_CHANNEL: Record<ChannelType, string> = {
  EMAIL: QUEUE_NAMES.deliveryEmail,
  SLACK: QUEUE_NAMES.deliverySlack,
  DISCORD: QUEUE_NAMES.deliveryDiscord,
  TELEGRAM: QUEUE_NAMES.deliveryTelegram,
};

export const SEND_JOB_NAME = 'send';

export const OUTBOX_EVENT_TYPES = {
  deliveryEnqueue: 'DELIVERY_ENQUEUE',
} as const;

/** 큐 payload는 식별자만 담는다. 본문과 자격 증명은 항상 DB에서 읽는다. */
export interface SendDeliveryJob {
  deliveryId: string;
  organizationId: string;
}

// Prisma Json 컬럼에 저장하므로 interface가 아닌 type 별칭을 사용한다.
export type DeliveryEnqueuePayload = {
  deliveryId: string;
  organizationId: string;
  channelType: ChannelType;
  queueEpoch: number;
};

/** BullMQ는 커스텀 jobId에 ':'를 허용하지 않는다. */
export function buildDeliveryJobId(deliveryId: string, queueEpoch: number): string {
  return `${deliveryId}-${queueEpoch}`;
}
