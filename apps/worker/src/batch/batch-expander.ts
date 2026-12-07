import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { createEnqueueEvents, type Prisma, PrismaService } from '@notifyhub/database';
import { renderTemplate } from '@notifyhub/shared';

/** 한 트랜잭션에서 만들 Message 수. 너무 크면 잠금이 길어지고, 작으면 왕복이 늘어난다. */
export const EXPAND_CHUNK_SIZE = 100;

interface Recipient {
  to: string;
  variables?: Record<string, string>;
}

/**
 * Batch를 받는 사람마다 Message + Delivery + Outbox 이벤트로 펼친다.
 * 조각(chunk)마다 한 트랜잭션이며, Batch 행을 잠근 채 expandedCount를 함께 올린다.
 * 그래서 어디서 죽거나 같은 이벤트가 두 번 와도 다음 조각부터 이어가고, (batchId, batchIndex)
 * 유니크 키가 마지막 방어선이 되어 같은 사람에게 Message가 두 번 만들어지지 않는다.
 */
@Injectable()
export class BatchExpander {
  private readonly logger = new Logger('BatchExpander');

  constructor(private readonly prisma: PrismaService) {}

  /** 끝날 때까지 조각을 반복한다. 반환값은 이번 호출에서 만든 Message 수다. */
  async expand(batchId: string, chunkSize = EXPAND_CHUNK_SIZE): Promise<number> {
    let created = 0;
    let made: number;

    do {
      made = await this.prisma.$transaction((tx) => this.expandChunk(tx, batchId, chunkSize), {
        timeout: 30_000,
      });
      created += made;
    } while (made > 0);

    if (created > 0) {
      this.logger.log(`Expanded batch ${batchId}: ${created} messages`);
    }

    return created;
  }

  private async expandChunk(
    tx: Prisma.TransactionClient,
    batchId: string,
    chunkSize: number,
  ): Promise<number> {
    // 취소와 다른 Worker의 같은 이벤트가 이 잠금에서 순서대로 처리된다.
    await tx.$queryRaw`SELECT id FROM batch WHERE id = ${batchId} FOR UPDATE`;

    const batch = await tx.batch.findUnique({ where: { id: batchId } });

    if (!batch || batch.canceledAt || batch.expandedCount >= batch.total) {
      return 0;
    }

    const start = batch.expandedCount;
    const recipients = (batch.recipients as unknown as Recipient[]).slice(start, start + chunkSize);
    const channel = await tx.channel.findFirst({
      where: { id: batch.channelId, organizationId: batch.organizationId },
      select: { type: true, enabled: true, deletedAt: true },
    });

    if (!channel) {
      throw new Error(`Channel ${batch.channelId} of batch ${batchId} no longer exists`);
    }

    // 펼치는 사이에 채널이 꺼지거나 지워졌다면 보내지 못한 채로 남겨 사람마다 실패를 보이게 한다.
    // 채널을 다시 켜면 메시지별 수동 재시도로 보낼 수 있다.
    const available = channel.enabled && channel.deletedAt === null;
    const defaults = (batch.variables ?? {}) as Record<string, string>;
    const rows = recipients.map((recipient, offset) => {
      const rendered = batch.templateId
        ? renderTemplate(
            { subject: batch.subject, body: batch.body },
            { ...defaults, ...recipient.variables },
          )
        : { ok: true as const, subject: batch.subject, body: batch.body };

      if (!rendered.ok) {
        // 접수할 때 모두 검사하므로 여기서는 일어나지 않는다. 일어나면 조용히 건너뛰지 않고 멈춘다.
        throw new Error(`Batch ${batchId} recipient ${start + offset} is missing variables`);
      }

      return {
        messageId: randomUUID(),
        deliveryId: randomUUID(),
        index: start + offset,
        recipient: recipient.to,
        subject: rendered.subject,
        body: rendered.body,
      };
    });

    await tx.message.createMany({
      data: rows.map((row) => ({
        id: row.messageId,
        organizationId: batch.organizationId,
        projectId: batch.projectId,
        templateId: batch.templateId,
        subject: row.subject,
        body: row.body,
        metadata: batch.metadata ?? undefined,
        scheduledAt: batch.scheduledAt,
        batchId: batch.id,
        batchIndex: row.index,
        status: available ? 'PENDING' : 'FAILED',
      })),
    });

    await tx.delivery.createMany({
      data: rows.map((row) => ({
        id: row.deliveryId,
        organizationId: batch.organizationId,
        messageId: row.messageId,
        channelId: batch.channelId,
        recipient: row.recipient,
        status: available ? ('PENDING' as const) : ('FAILED' as const),
        lastErrorCode: available ? null : 'CHANNEL_UNAVAILABLE',
      })),
    });

    if (available) {
      await createEnqueueEvents(
        tx,
        rows.map((row) => ({
          id: row.deliveryId,
          organizationId: batch.organizationId,
          attemptCount: 0,
          queueEpoch: 0,
          channel: { type: channel.type },
        })),
      );
    }

    await tx.batch.update({
      where: { id: batch.id },
      data: { expandedCount: start + rows.length },
    });

    return rows.length;
  }
}
