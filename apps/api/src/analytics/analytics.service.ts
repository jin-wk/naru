import { Injectable } from '@nestjs/common';
import {
  type DeliveryCounts,
  USAGE_RANGES,
  type Usage,
  type UsageQuery,
} from '@notifyhub/contracts';
import { type DeliveryStatus, Prisma, PrismaService } from '@notifyhub/database';
import { assertProjectInOrganization } from '../common/project.js';

/** SCHEDULED는 DB 상태가 아니라, 예약 시각을 기다리는 PENDING을 집계에서 나눈 것이다. */
const GROUPS: Record<DeliveryStatus | 'SCHEDULED', keyof DeliveryCounts> = {
  SCHEDULED: 'scheduled',
  PENDING: 'inProgress',
  QUEUED: 'inProgress',
  SENDING: 'inProgress',
  RETRY_WAIT: 'inProgress',
  SENT: 'succeeded',
  DELIVERED: 'succeeded',
  FAILED: 'failed',
  CANCELED: 'canceled',
};

const emptyCounts = (): DeliveryCounts => ({
  succeeded: 0,
  failed: 0,
  inProgress: 0,
  scheduled: 0,
  canceled: 0,
});

interface Row {
  bucket: number;
  channelId: string;
  status: DeliveryStatus | 'SCHEDULED';
  count: number;
  lastAcceptedAt: Date;
}

@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async usage(organizationId: string, query: UsageQuery): Promise<Usage> {
    const { projectId, range } = query;
    await assertProjectInOrganization(this.prisma, organizationId, projectId);

    const { buckets, bucketSeconds } = USAGE_RANGES[range];
    const offset = query.utcOffsetMinutes * 60;
    const now = Math.floor(Date.now() / 1000);
    const to = (Math.floor((now + offset) / bucketSeconds) + 1) * bucketSeconds - offset;
    const from = to - buckets * bucketSeconds;
    const fromDate = new Date(from * 1000);
    const toDate = new Date(to * 1000);
    const inRange = { organizationId, projectId, createdAt: { gte: fromDate, lt: toDate } };

    const [rows, messages, p95AttemptMs, channels, failures] = await Promise.all([
      this.countDeliveries(organizationId, projectId, from, to, bucketSeconds, now),
      this.prisma.message.count({ where: inRange }),
      this.attemptP95(organizationId, projectId, from, to),
      this.prisma.channel.findMany({
        where: { organizationId, projectId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, type: true, enabled: true, deletedAt: true },
      }),
      this.prisma.delivery.findMany({
        // 재시도할 수 있는 것만, 재시도 단위인 메시지마다 한 줄.
        where: {
          organizationId,
          status: 'FAILED',
          message: { projectId },
          channel: { enabled: true, deletedAt: null },
        },
        orderBy: { updatedAt: 'desc' },
        distinct: ['messageId'],
        take: 5,
        select: {
          id: true,
          messageId: true,
          lastErrorCode: true,
          updatedAt: true,
          channel: { select: { name: true, type: true } },
          message: { select: { subject: true, body: true } },
        },
      }),
    ]);

    const totals = emptyCounts();
    const series = Array.from({ length: buckets }, (_, index) => ({
      start: new Date((from + index * bucketSeconds) * 1000).toISOString(),
      ...emptyCounts(),
    }));
    const byChannel = new Map<string, DeliveryCounts & { lastAcceptedAt: Date | null }>();

    for (const row of rows) {
      const group = GROUPS[row.status];
      const channel = byChannel.get(row.channelId) ?? { ...emptyCounts(), lastAcceptedAt: null };
      const bucket = series[row.bucket];

      totals[group] += row.count;
      channel[group] += row.count;

      if (bucket) {
        bucket[group] += row.count;
      }

      if (!channel.lastAcceptedAt || channel.lastAcceptedAt < row.lastAcceptedAt) {
        channel.lastAcceptedAt = row.lastAcceptedAt;
      }

      byChannel.set(row.channelId, channel);
    }

    return {
      range,
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      messages,
      totals,
      p95AttemptMs,
      series,
      // 삭제한 채널은 이 기간에 보낸 것이 있을 때만 보여준다.
      channels: channels
        .filter((channel) => !channel.deletedAt || byChannel.has(channel.id))
        .map((channel) => {
          const counts = byChannel.get(channel.id) ?? { ...emptyCounts(), lastAcceptedAt: null };

          return {
            ...counts,
            channelId: channel.id,
            name: channel.name,
            type: channel.type,
            enabled: channel.enabled,
            lastAcceptedAt: counts.lastAcceptedAt?.toISOString() ?? null,
          };
        }),
      recentFailures: failures.map((delivery) => ({
        deliveryId: delivery.id,
        messageId: delivery.messageId,
        title: delivery.message.subject || delivery.message.body.slice(0, 120),
        channelName: delivery.channel.name,
        channelType: delivery.channel.type,
        errorCode: delivery.lastErrorCode,
        failedAt: delivery.updatedAt.toISOString(),
      })),
    };
  }

  /** 접수 시각 기준으로 구간, 채널, 상태별 Delivery 수를 센다. */
  private countDeliveries(
    organizationId: string,
    projectId: string,
    from: number,
    to: number,
    bucketSeconds: number,
    now: number,
  ) {
    return this.prisma.$queryRaw<Row[]>`
      SELECT floor((extract(epoch FROM m.created_at) - ${from}::bigint) / ${bucketSeconds}::int)::int AS "bucket",
             d.channel_id AS "channelId",
             CASE
               WHEN d.status = 'PENDING'
                 AND m.scheduled_at > to_timestamp(${now}::bigint) AT TIME ZONE 'UTC'
               THEN 'SCHEDULED'
               ELSE d.status::text
             END AS "status",
             count(*)::int AS "count",
             max(m.created_at) AS "lastAcceptedAt"
      FROM message m
      JOIN delivery d ON d.message_id = m.id
      WHERE ${acceptedBetween(organizationId, projectId, from, to)}
      GROUP BY 1, 2, 3`;
  }

  private async attemptP95(organizationId: string, projectId: string, from: number, to: number) {
    const [row] = await this.prisma.$queryRaw<{ p95: number | null }[]>`
      SELECT (percentile_cont(0.95) WITHIN GROUP (ORDER BY a.duration_ms))::int AS "p95"
      FROM message m
      JOIN delivery d ON d.message_id = m.id
      JOIN delivery_attempt a ON a.delivery_id = d.id
      WHERE ${acceptedBetween(organizationId, projectId, from, to)}`;

    return row?.p95 ?? null;
  }
}

// created_at은 시간대 없는 UTC 값이므로, 세션 시간대에 영향받지 않게 UTC로 바꿔 비교한다.
function acceptedBetween(organizationId: string, projectId: string, from: number, to: number) {
  return Prisma.sql`m.organization_id = ${organizationId}
    AND m.project_id = ${projectId}
    AND m.created_at >= to_timestamp(${from}::bigint) AT TIME ZONE 'UTC'
    AND m.created_at < to_timestamp(${to}::bigint) AT TIME ZONE 'UTC'`;
}
