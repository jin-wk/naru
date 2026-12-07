import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type BatchExpandPayload,
  buildDeliveryJobId,
  buildWebhookJobId,
  type DeliveryEnqueuePayload,
  OUTBOX_EVENT_TYPES,
  SEND_JOB_NAME,
  WEBHOOK_JOB_NAME,
  type WebhookEnqueuePayload,
} from '@notifyhub/contracts';
import { type OutboxEvent, PrismaService } from '@notifyhub/database';
import { BatchExpander } from '../batch/batch-expander.js';
import type { WorkerEnv } from '../config/env.js';
import { QueueService } from '../queue/queue.service.js';

const BATCH_SIZE = 50;
const POLL_INTERVAL_MS = 500;
const MAX_PUBLISH_ATTEMPTS = 10;
// 재시도는 DB 상태로 관리하므로 BullMQ 재시도는 쓰지 않는다.
const JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: { age: 3600 },
  removeOnFail: { age: 24 * 3600 },
};

/**
 * Transactional Outbox 소비자.
 * DB 트랜잭션으로 저장된 이벤트를 읽어 BullMQ에 등록한다.
 * 저장과 큐 등록 사이에 프로세스가 죽어도 이벤트가 DB에 남아 있으므로 유실되지 않는다.
 */
@Injectable()
export class OutboxDispatcher implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('OutboxDispatcher');
  private readonly workerId = `worker-${randomUUID().slice(0, 8)}`;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly batches: BatchExpander,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  onApplicationBootstrap(): void {
    this.schedule();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);

    await this.running;
  }

  private schedule(): void {
    if (this.stopped) {
      return;
    }

    this.timer = setTimeout(() => {
      this.running = this.tick().finally(() => this.schedule());
    }, POLL_INTERVAL_MS);
  }

  private async tick(): Promise<void> {
    try {
      await this.recoverStale();

      let processed: number;

      do {
        processed = await this.dispatchBatch();
      } while (processed === BATCH_SIZE && !this.stopped);
    } catch (error) {
      this.logger.error('Outbox tick failed', error instanceof Error ? error.stack : String(error));
    }
  }

  /** Dispatcher가 PROCESSING 상태로 죽은 이벤트를 다시 처리 대상으로 돌린다. */
  private async recoverStale(): Promise<void> {
    const { count } = await this.prisma.outboxEvent.updateMany({
      where: {
        status: 'PROCESSING',
        lockedAt: {
          lt: new Date(Date.now() - this.config.get('OUTBOX_STALE_PROCESSING_MS', { infer: true })),
        },
      },
      data: { status: 'PENDING', lockedAt: null, lockedBy: null },
    });

    if (count > 0) {
      this.logger.warn(`Recovered ${count} stale outbox events`);
    }
  }

  private async dispatchBatch(): Promise<number> {
    const events = await this.claim();

    for (const event of events) {
      await this.publish(event);
    }

    return events.length;
  }

  /** SKIP LOCKED로 여러 Worker가 같은 이벤트를 잡지 않게 한다. */
  private claim(): Promise<OutboxEvent[]> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM outbox_event
        WHERE status = 'PENDING'::outbox_status
          AND available_at <= ${new Date().toISOString()}::timestamptz AT TIME ZONE 'UTC'
        ORDER BY created_at
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED`;

      if (rows.length === 0) {
        return [];
      }

      const ids = rows.map((row) => row.id);

      await tx.outboxEvent.updateMany({
        where: { id: { in: ids } },
        data: { status: 'PROCESSING', lockedAt: new Date(), lockedBy: this.workerId },
      });

      return tx.outboxEvent.findMany({ where: { id: { in: ids } }, orderBy: { createdAt: 'asc' } });
    });
  }

  private async publish(event: OutboxEvent): Promise<void> {
    try {
      switch (event.type) {
        case OUTBOX_EVENT_TYPES.deliveryEnqueue:
          await this.publishDelivery(event);
          break;
        case OUTBOX_EVENT_TYPES.webhookDeliver:
          await this.publishWebhook(event);
          break;
        case OUTBOX_EVENT_TYPES.batchExpand:
          await this.expandBatch(event);
          break;
        default:
          throw new Error(`Unsupported outbox event type: ${event.type}`);
      }
    } catch (error) {
      await this.markFailed(event, error);
    }
  }

  private async publishDelivery(event: OutboxEvent): Promise<void> {
    const payload = event.payload as DeliveryEnqueuePayload;

    // 외부 호출(Valkey)은 DB 트랜잭션 밖에서 실행한다.
    // jobId가 고정이라 이 이후에 죽어 재처리해도 같은 작업이 중복 등록되지 않는다.
    await this.queues.forChannel(payload.channelType).add(
      SEND_JOB_NAME,
      { deliveryId: payload.deliveryId, organizationId: payload.organizationId },
      {
        ...JOB_OPTIONS,
        jobId: buildDeliveryJobId(payload.deliveryId, payload.queueEpoch, payload.attemptCount),
      },
    );

    await this.prisma.$transaction([
      this.markPublished(event),
      // Worker가 먼저 집어 가면 이미 SENDING 이상이다. 그 시도가 벌써 실패해 다음 재시도를
      // 기다리는 중일 수도 있으므로 시도 횟수까지 같을 때만 QUEUED로 바꾼다.
      this.prisma.delivery.updateMany({
        where: {
          id: payload.deliveryId,
          status: { in: ['PENDING', 'RETRY_WAIT'] },
          attemptCount: payload.attemptCount ?? 0,
        },
        data: { status: 'QUEUED' },
      }),
    ]);
  }

  /** Webhook 이벤트에는 QUEUED 상태가 없으므로 Outbox만 갱신한다. */
  private async publishWebhook(event: OutboxEvent): Promise<void> {
    const payload = event.payload as WebhookEnqueuePayload;

    await this.queues.webhooks.add(
      WEBHOOK_JOB_NAME,
      { webhookEventId: payload.webhookEventId, organizationId: payload.organizationId },
      {
        ...JOB_OPTIONS,
        jobId: buildWebhookJobId(payload.webhookEventId, payload.queueEpoch, payload.attemptCount),
      },
    );

    await this.markPublished(event);
  }

  /**
   * Batch를 Message들로 펼친다. 큐 등록이 아니라 DB 작업이라 Dispatcher가 직접 처리한다.
   * 도중에 실패하면 이벤트가 재시도되고, 펼친 만큼은 expandedCount가 기억하므로 이어서 진행한다.
   */
  private async expandBatch(event: OutboxEvent): Promise<void> {
    const payload = event.payload as BatchExpandPayload;

    await this.batches.expand(payload.batchId);
    await this.markPublished(event);
  }

  private markPublished(event: OutboxEvent) {
    return this.prisma.outboxEvent.updateMany({
      where: { id: event.id, status: 'PROCESSING' },
      data: { status: 'PUBLISHED', publishedAt: new Date(), lockedAt: null, lockedBy: null },
    });
  }

  private async markFailed(event: OutboxEvent, error: unknown): Promise<void> {
    const attempts = event.attempts + 1;
    const exhausted = attempts >= MAX_PUBLISH_ATTEMPTS;
    const backoffMs = Math.min(2 ** attempts * 1000, 60_000);
    const message = error instanceof Error ? error.message : String(error);

    this.logger.warn(`Outbox event ${event.id} publish failed (attempt ${attempts}): ${message}`);

    await this.prisma.outboxEvent.update({
      where: { id: event.id },
      data: {
        attempts,
        lastError: message.slice(0, 500),
        status: exhausted ? 'FAILED' : 'PENDING',
        availableAt: new Date(Date.now() + backoffMs),
        lockedAt: null,
        lockedBy: null,
      },
    });
  }
}
