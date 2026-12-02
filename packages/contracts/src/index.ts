export const QUEUE_NAMES = {
  maintenance: 'maintenance',
  deliveryEmail: 'delivery.email',
  deliverySlack: 'delivery.slack',
  deliveryDiscord: 'delivery.discord',
  deliveryTelegram: 'delivery.telegram',
  webhook: 'webhook',
} as const;

export interface PingJob {
  sentAt: string;
}

export type ChannelType = 'EMAIL' | 'SLACK' | 'DISCORD' | 'TELEGRAM';
