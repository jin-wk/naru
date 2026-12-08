// API 응답 형태. 날짜는 JSON이라 문자열이다.
import type { ChannelType, WebhookEventType } from '@naru/contracts';

export interface WebhookEndpoint {
  id: string;
  projectId: string;
  url: string;
  events: WebhookEventType[];
  enabled: boolean;
  createdAt: string;
}

export type WebhookEvent = {
  id: string;
  endpointId: string;
  status: 'PENDING' | 'SENDING' | 'RETRY_WAIT' | 'DELIVERED' | 'FAILED';
  attemptCount: number;
  nextAttemptAt: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
  createdAt: string;
  deliveredAt: string | null;
} & (
  | {
      eventType: 'delivery.sent' | 'delivery.failed';
      payload: { messageId: string; channelType: ChannelType };
    }
  | {
      eventType: 'campaign.failed';
      payload: { campaignId: string; campaignName: string; reason: string | null };
    }
);

export interface Template {
  id: string;
  projectId: string;
  name: string;
  subject: string | null;
  body: string;
  variables: string[];
  version: number;
  updatedAt: string;
}

export type MessageStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'PARTIALLY_FAILED'
  | 'FAILED'
  | 'CANCELED';

export type DeliveryStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'SENDING'
  | 'SENT'
  | 'DELIVERED'
  | 'RETRY_WAIT'
  | 'FAILED'
  | 'CANCELED';

export interface Attempt {
  attemptNumber: number;
  status: 'STARTED' | 'SUCCEEDED' | 'FAILED_RETRYABLE' | 'FAILED_PERMANENT' | 'TIMED_OUT';
  errorCode: string | null;
  errorMessage: string | null;
  providerMessageId: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
}

export interface Delivery {
  id: string;
  channelId: string;
  channel: { name: string; type: ChannelType };
  recipient: string;
  status: DeliveryStatus;
  attemptCount: number;
  nextAttemptAt: string | null;
  providerMessageId: string | null;
  lastErrorCode: string | null;
  sentAt: string | null;
  createdAt: string;
}

export interface Message {
  id: string;
  templateId: string | null;
  status: MessageStatus;
  subject: string | null;
  body: string;
  metadata: Record<string, unknown> | null;
  scheduledAt: string | null;
  createdAt: string;
  deliveries: Delivery[];
}

export interface MessageDetail extends Message {
  deliveries: (Delivery & { attempts: Attempt[] })[];
}

export interface Page<T> extends List<T> {
  nextCursor: string | null;
}

export interface List<T> {
  data: T[];
}

export interface Me {
  userId: string;
  role: string;
  organization: { id: string; name: string };
}

export interface Project {
  id: string;
  name: string;
  createdAt: string;
}

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface Channel {
  id: string;
  projectId: string;
  type: ChannelType;
  name: string;
  config: {
    from?: string;
    /** Email 전용. 없으면 Resend */
    provider?: 'resend' | 'smtp';
    host?: string;
    port?: number;
    channel?: string;
    channelId?: string;
    chatId?: string;
  };
  maxAttempts: number;
  enabled: boolean;
  createdAt: string;
}

export type BatchStatus =
  | 'SCHEDULED'
  | 'EXPANDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_FAILURES'
  | 'CANCELED';

/** 대량 발송 하나. 받는 사람 목록은 내려주지 않고 개수와 진행 상황만 있다. */
export interface Batch {
  id: string;
  title: string;
  status: BatchStatus;
  channelId: string;
  templateId: string | null;
  total: number;
  /** 지금까지 메시지로 펼친 수 */
  expanded: number;
  messages: { pending: number; completed: number; failed: number };
  scheduledAt: string | null;
  canceledAt: string | null;
  createdAt: string;
}

export type CampaignFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

/** 정해진 일정마다 같은 받는 사람 목록에 보내는 반복 대량 발송. 목록에는 받는 사람이 없고 상세에만 있다. */
export interface Campaign {
  id: string;
  name: string;
  channelId: string;
  templateId: string | null;
  subject: string | null;
  text: string | null;
  /** 템플릿 변수의 기본값. 받는 사람이 없는 캠페인(Slack/Discord)은 이 값으로 채운다. */
  variables: Record<string, string> | null;
  frequency: CampaignFrequency;
  /** 현지 시각 HH:MM */
  time: string;
  /** IANA 시간대 */
  timezone: string;
  /** 1=월 … 7=일 */
  weekdays: number[];
  dayOfMonth: number | null;
  enabled: boolean;
  nextRunAt: string | null;
  recipientCount: number;
  recipients?: { to: string; variables?: Record<string, string> }[];
  createdAt: string;
  updatedAt: string;
}

export type CampaignRunStatus = 'CREATED' | 'SKIPPED' | 'FAILED';

/** 예정 시각 하나의 결과. 실행되지 못한 것도 남는다. */
export interface CampaignRun {
  id: string;
  occurrenceAt: string;
  status: CampaignRunStatus;
  reason: string | null;
  detail: Record<string, unknown> | null;
  batchId: string | null;
  createdAt: string;
}
