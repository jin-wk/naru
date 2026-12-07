// API 응답 형태. 날짜는 JSON이라 문자열이다.
import type { ChannelType } from '@notifyhub/contracts';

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

/** 상세 조회에는 Delivery마다 시도 이력이 붙는다. */
export interface MessageDetail extends Message {
  deliveries: (Delivery & { attempts: Attempt[] })[];
}

export interface Page<T> {
  data: T[];
  /** 다음 페이지가 없으면 null. 그대로 `cursor`에 넣으면 이어서 읽는다. */
  nextCursor: string | null;
}

export type BatchStatus =
  | 'SCHEDULED'
  | 'EXPANDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_FAILURES'
  | 'CANCELED';

/** 받는 사람 목록은 내려주지 않는다. 진행 상황은 `messages`의 개수로 본다. */
export interface Batch {
  id: string;
  /** 제목이나 본문 앞부분(80자). 템플릿이면 치환 전 원문이다. */
  title: string;
  status: BatchStatus;
  channelId: string;
  templateId: string | null;
  total: number;
  /** 지금까지 Message로 펼친 수 */
  expanded: number;
  messages: { pending: number; completed: number; failed: number };
  scheduledAt: string | null;
  canceledAt: string | null;
  createdAt: string;
}
