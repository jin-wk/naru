import { z } from 'zod';
import type { ChannelType } from './queue.js';

export const USAGE_RANGES = {
  '24h': { buckets: 24, bucketSeconds: 3600 },
  '7d': { buckets: 7, bucketSeconds: 86_400 },
  '30d': { buckets: 30, bucketSeconds: 86_400 },
} as const;

export type UsageRange = keyof typeof USAGE_RANGES;

export const usageQuerySchema = z.object({
  projectId: z.string().min(1),
  range: z.enum(['24h', '7d', '30d']).default('24h'),
  /** 일 단위 구간을 보는 사람의 자정에 맞추기 위한 UTC 차이(분). 한국은 540. */
  utcOffsetMinutes: z.coerce.number().int().min(-840).max(840).default(0),
});
export type UsageQuery = z.infer<typeof usageQuerySchema>;

/**
 * Delivery 수. succeeded는 발송됨과 전달됨, inProgress는 아직 결과가 정해지지 않은 것,
 * scheduled는 예약 시각을 기다리는 것.
 */
export interface DeliveryCounts {
  succeeded: number;
  failed: number;
  inProgress: number;
  scheduled: number;
  canceled: number;
}

export interface Usage {
  range: UsageRange;
  from: string;
  to: string;
  messages: number;
  totals: DeliveryCounts;
  /** 구간 안에 끝난 시도의 소요 시간 95백분위수. 시도가 없으면 null. */
  p95AttemptMs: number | null;
  series: (DeliveryCounts & { start: string })[];
  channels: (DeliveryCounts & {
    channelId: string;
    name: string;
    type: ChannelType;
    enabled: boolean;
    lastAcceptedAt: string | null;
  })[];
  /** 기간과 무관하게, 재시도할 수 있는 최근 실패. 메시지마다 하나. */
  recentFailures: {
    deliveryId: string;
    messageId: string;
    title: string;
    channelName: string;
    channelType: ChannelType;
    errorCode: string | null;
    failedAt: string;
  }[];
}

/** 조직의 이번 달(UTC) 발송 사용량. 상한을 넘기면 접수가 거절된다. */
export interface MonthlyQuota {
  period: string;
  used: number;
  limit: number;
  resetsAt: string;
}
