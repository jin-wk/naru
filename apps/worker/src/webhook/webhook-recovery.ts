import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { buildWebhookJobId } from '@notifyhub/contracts';
import {
  createWebhookEnqueueEvent,
  type Prisma,
  PrismaService,
  type WebhookEvent,
} from '@notifyhub/database';
import type { WorkerEnv } from '../config/env.js';
import { QueueService } from '../queue/queue.service.js';
import { webhookRetryPolicy } from './webhook-policy.js';
import { applyWebhookFailure } from './webhook-schedule.js';

const BATCH_SIZE = 100;
const FINISHED_JOB_STATES = ['completed', 'failed'];

/** Webhook 이벤트의 DB와 큐 불일치를 복구한다. 실행 주기는 Reconciler가 정한다. */
@Injectable()
export class WebhookRecovery {
  private readonly logger = new Logger('WebhookRecovery');

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  /** 전달 중 Worker가 사라진 이벤트를 회수한다. 수신 측에는 이미 도착했을 수 있다. */
  async recoverStuckSending(): Promise<void> {
    const stuck = await this.prisma.webhookEvent.findMany({
      where: { status: 'SENDING', lockedAt: { lt: this.cutoff('SENDING_STALE_MS') } },
      orderBy: { lockedAt: 'asc' },
      take: BATCH_SIZE,
    });

    for (const event of stuck) {
      const status = await this.prisma.$transaction((tx) =>
        applyWebhookFailure(tx, event, { code: 'WORKER_LOST' }, webhookRetryPolicy(this.config)),
      );

      if (status) {
        this.logger.warn(`Recovered stuck webhook ${event.id} -> ${status}`);
      }
    }
  }

  /** 큐에 있어야 하는데 작업도 대기 중인 Outbox 이벤트도 없는 Webhook을 다시 등록한다. */
  async republishLost(): Promise<void> {
    const cutoff = this.cutoff('QUEUED_STALE_MS');
    const candidates = await this.prisma.webhookEvent.findMany({
      where: {
        updatedAt: { lt: cutoff },
        OR: [{ status: 'PENDING' }, { status: 'RETRY_WAIT', nextAttemptAt: { lt: cutoff } }],
      },
      orderBy: { updatedAt: 'asc' },
      take: BATCH_SIZE,
    });

    for (const event of candidates) {
      await this.republishIfLost(event);
    }
  }

  private async republishIfLost(event: WebhookEvent): Promise<void> {
    const pending = await this.prisma.outboxEvent.count({
      where: { status: { in: ['PENDING', 'PROCESSING'] }, aggregateId: event.id },
    });

    if (pending > 0) {
      return;
    }

    const job = await this.queues.webhooks.getJob(
      buildWebhookJobId(event.id, event.queueEpoch, event.attemptCount),
    );

    if (job && !FINISHED_JOB_STATES.includes(await job.getState())) {
      await this.touch(this.prisma, event);

      return;
    }

    await job?.remove();

    const republished = await this.prisma.$transaction(async (tx) => {
      if (!(await this.touch(tx, event))) {
        return false;
      }

      await createWebhookEnqueueEvent(tx, event);

      return true;
    });

    if (republished) {
      this.logger.warn(`Republished lost webhook ${event.id} (${event.status})`);
    }
  }

  /** 읽은 뒤로 아무도 바꾸지 않았을 때만 성공한다. */
  private async touch(tx: Prisma.TransactionClient, event: WebhookEvent): Promise<boolean> {
    const { count } = await tx.webhookEvent.updateMany({
      where: { id: event.id, status: event.status, updatedAt: event.updatedAt },
      data: { updatedAt: new Date() },
    });

    return count === 1;
  }

  private cutoff(key: 'SENDING_STALE_MS' | 'QUEUED_STALE_MS'): Date {
    return new Date(Date.now() - this.config.get(key, { infer: true }));
  }
}
