import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { buildDeliveryJobId, type ChannelType } from '@notifyhub/contracts';
import {
  createEnqueueEvent,
  type Prisma,
  PrismaService,
  refreshMessageStatus,
} from '@notifyhub/database';
import type { WorkerEnv } from '../config/env.js';
import { applyFailure } from '../delivery/delivery-schedule.js';
import { QueueService } from '../queue/queue.service.js';
import { WebhookRecovery } from '../webhook/webhook-recovery.js';

const BATCH_SIZE = 100;
const PUBLISHED_RETENTION_MS = 7 * 24 * 60 * 60_000;
const FINISHED_JOB_STATES = ['completed', 'failed'];

type StaleDelivery = Prisma.DeliveryGetPayload<{ include: { channel: true } }>;

/**
 * PostgreSQL(진실 원천)과 큐의 불일치를 복구한다.
 * BullMQ 반복 작업이 아니라 프로세스 내부 루프로 돌린다. 반복 일정이 Valkey에 저장되면
 * 정작 복구해야 하는 Valkey 유실 상황에서 함께 사라지기 때문이다.
 * 모든 변경이 조건부 UPDATE라 Worker 여러 대가 동시에 돌려도 안전하다.
 */
@Injectable()
export class Reconciler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Reconciler');
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly config: ConfigService<WorkerEnv, true>,
    private readonly webhooks: WebhookRecovery,
  ) {
    const sendTimeout = Math.max(
      config.get('SEND_TIMEOUT_MS', { infer: true }),
      config.get('WEBHOOK_TIMEOUT_MS', { infer: true }),
    );
    const sendingStale = config.get('SENDING_STALE_MS', { infer: true });

    // 아직 발송 중인 작업을 회수하면 중복 발송이 되므로 설정 오류는 부팅에서 막는다.
    if (sendingStale <= sendTimeout) {
      throw new Error(
        'SENDING_STALE_MS must be greater than SEND_TIMEOUT_MS and WEBHOOK_TIMEOUT_MS',
      );
    }
  }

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

    this.timer = setTimeout(
      () => {
        this.running = this.tick().finally(() => this.schedule());
      },
      this.config.get('RECONCILE_INTERVAL_MS', { infer: true }),
    );
  }

  private async tick(): Promise<void> {
    try {
      await this.recoverStuckSending();
      await this.republishLost();
      await this.webhooks.recoverStuckSending();
      await this.webhooks.republishLost();
      await this.purgePublishedEvents();
      await this.purgeExpiredKeys();
    } catch (error) {
      this.logger.error('Reconcile failed', error instanceof Error ? error.stack : String(error));
    }
  }

  /**
   * 발송 중 Worker가 사라진 Delivery를 회수한다.
   * Provider에는 이미 전달됐을 수 있어 재시도는 중복 발송 가능성을 가진다(at-least-once).
   */
  private async recoverStuckSending(): Promise<void> {
    const cutoff = this.cutoff('SENDING_STALE_MS');
    const stuck = await this.prisma.delivery.findMany({
      where: { status: 'SENDING', lockedAt: { lt: cutoff } },
      include: { channel: true },
      orderBy: { lockedAt: 'asc' },
      take: BATCH_SIZE,
    });

    for (const delivery of stuck) {
      const status = await this.prisma.$transaction(async (tx) => {
        const applied = await applyFailure(
          tx,
          delivery,
          { code: 'WORKER_LOST', retryable: true },
          {
            baseMs: this.config.get('RETRY_BASE_MS', { infer: true }),
            maxMs: this.config.get('RETRY_MAX_MS', { infer: true }),
          },
        );

        if (!applied) {
          return null;
        }

        await tx.deliveryAttempt.updateMany({
          where: {
            deliveryId: delivery.id,
            attemptNumber: delivery.attemptCount,
            status: 'STARTED',
          },
          data: {
            status: 'TIMED_OUT',
            errorCode: 'WORKER_LOST',
            errorMessage: 'Worker stopped before recording the result; the send may have happened',
            finishedAt: new Date(),
          },
        });

        await refreshMessageStatus(tx, delivery.messageId);

        return applied;
      });

      if (status) {
        this.logger.warn(`Recovered stuck delivery ${delivery.id} -> ${status}`);
      }
    }
  }

  /** 큐에 있어야 하는데 작업도 대기 중인 Outbox 이벤트도 없는 Delivery를 다시 등록한다. */
  private async republishLost(): Promise<void> {
    const cutoff = this.cutoff('QUEUED_STALE_MS');
    const candidates = await this.prisma.delivery.findMany({
      where: {
        updatedAt: { lt: cutoff },
        OR: [
          { status: { in: ['PENDING', 'QUEUED'] } },
          { status: 'RETRY_WAIT', nextAttemptAt: { lt: cutoff } },
        ],
        // 예약을 기다리는 Delivery는 갱신되지 않으므로, 빼지 않으면 매번 앞자리를 차지해 다른 후보를 막는다.
        message: { OR: [{ scheduledAt: null }, { scheduledAt: { lt: cutoff } }] },
      },
      include: { channel: true },
      orderBy: { updatedAt: 'asc' },
      take: BATCH_SIZE,
    });

    for (const delivery of candidates) {
      await this.republishIfLost(delivery);
    }
  }

  private async republishIfLost(delivery: StaleDelivery): Promise<void> {
    const pendingEvents = await this.prisma.outboxEvent.count({
      where: { status: { in: ['PENDING', 'PROCESSING'] }, aggregateId: delivery.id },
    });

    if (pendingEvents > 0) {
      return;
    }

    const queue = this.queues.forChannel(delivery.channel.type as ChannelType);
    const job = await queue.getJob(
      buildDeliveryJobId(delivery.id, delivery.queueEpoch, delivery.attemptCount),
    );

    if (job && !FINISHED_JOB_STATES.includes(await job.getState())) {
      // 단순히 밀려 있는 작업이다. updatedAt을 갱신해 다른 후보에게 순서를 넘긴다.
      await this.touch(this.prisma, delivery);

      return;
    }

    // 끝난 작업이 같은 jobId로 남아 있으면 다시 add해도 BullMQ가 무시한다.
    await job?.remove();

    const republished = await this.prisma.$transaction(async (tx) => {
      if (!(await this.touch(tx, delivery))) {
        return false;
      }

      await createEnqueueEvent(tx, delivery);

      return true;
    });

    if (republished) {
      this.logger.warn(`Republished lost delivery ${delivery.id} (${delivery.status})`);
    }
  }

  /** 읽은 뒤로 아무도 바꾸지 않았을 때만 성공한다. */
  private async touch(tx: Prisma.TransactionClient, delivery: StaleDelivery): Promise<boolean> {
    const { count } = await tx.delivery.updateMany({
      where: { id: delivery.id, status: delivery.status, updatedAt: delivery.updatedAt },
      data: { updatedAt: new Date() },
    });

    return count === 1;
  }

  private async purgePublishedEvents(): Promise<void> {
    await this.prisma.outboxEvent.deleteMany({
      where: {
        status: 'PUBLISHED',
        publishedAt: { lt: new Date(Date.now() - PUBLISHED_RETENTION_MS) },
      },
    });
  }

  private async purgeExpiredKeys(): Promise<void> {
    await this.prisma.idempotencyKey.deleteMany({ where: { expiresAt: { lte: new Date() } } });
  }

  private cutoff(key: 'SENDING_STALE_MS' | 'QUEUED_STALE_MS'): Date {
    return new Date(Date.now() - this.config.get(key, { infer: true }));
  }
}
