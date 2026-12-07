export type ChannelType = 'EMAIL' | 'SLACK' | 'DISCORD' | 'TELEGRAM';

export const QUEUE_NAMES = {
  deliveryEmail: 'delivery.email',
  deliverySlack: 'delivery.slack',
  deliveryDiscord: 'delivery.discord',
  deliveryTelegram: 'delivery.telegram',
  webhook: 'webhook',
} as const;

/** Provider별로 큐를 분리해 한 Provider의 장애가 다른 Provider를 막지 않게 한다. */
export const DELIVERY_QUEUE_BY_CHANNEL: Record<ChannelType, string> = {
  EMAIL: QUEUE_NAMES.deliveryEmail,
  SLACK: QUEUE_NAMES.deliverySlack,
  DISCORD: QUEUE_NAMES.deliveryDiscord,
  TELEGRAM: QUEUE_NAMES.deliveryTelegram,
};

export const SEND_JOB_NAME = 'send';
export const WEBHOOK_JOB_NAME = 'deliver';

export const OUTBOX_EVENT_TYPES = {
  deliveryEnqueue: 'DELIVERY_ENQUEUE',
  webhookDeliver: 'WEBHOOK_DELIVER',
  batchExpand: 'BATCH_EXPAND',
} as const;

export type BatchExpandPayload = { batchId: string; organizationId: string };

/** 큐 payload는 식별자만 담는다. 본문과 자격 증명은 항상 DB에서 읽는다. */
export interface SendDeliveryJob {
  deliveryId: string;
  organizationId: string;
  /** Circuit Breaker 때문에 미뤄진 횟수 */
  deferrals?: number;
}

// Prisma Json 컬럼에 저장하므로 interface가 아닌 type 별칭을 사용한다.
export type DeliveryEnqueuePayload = {
  deliveryId: string;
  organizationId: string;
  channelType: ChannelType;
  queueEpoch: number;
  /** 등록 시점까지 수행한 시도 횟수. 재시도마다 jobId가 달라지게 한다. */
  attemptCount?: number;
};

/**
 * 같은 시도의 중복 등록은 막고(BullMQ는 같은 jobId를 무시한다), 다음 시도는 새 작업이 되게 한다.
 * BullMQ는 커스텀 jobId에 ':'를 허용하지 않는다.
 */
export function buildDeliveryJobId(
  deliveryId: string,
  queueEpoch: number,
  attemptCount = 0,
): string {
  return `${deliveryId}-${queueEpoch}-${attemptCount}`;
}

export interface DeliverWebhookJob {
  webhookEventId: string;
  organizationId: string;
}

export type WebhookEnqueuePayload = {
  webhookEventId: string;
  organizationId: string;
  queueEpoch: number;
  attemptCount: number;
};

export function buildWebhookJobId(
  webhookEventId: string,
  queueEpoch: number,
  attemptCount: number,
): string {
  return `${webhookEventId}-${queueEpoch}-${attemptCount}`;
}
