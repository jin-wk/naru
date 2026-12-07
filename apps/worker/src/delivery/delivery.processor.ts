import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ChannelType, SendDeliveryJob } from '@notifyhub/contracts';
import {
  type AttemptStatus,
  type Prisma,
  PrismaService,
  publishDeliveryWebhooks,
  refreshMessageStatus,
} from '@notifyhub/database';
import type { SendMessageResult } from '@notifyhub/provider-sdk';
import {
  CircuitBreaker,
  type CircuitOutcome,
  type CircuitPermit,
  computeDeferDelayMs,
  decryptJson,
} from '@notifyhub/shared';
import { DelayedError, type Job } from 'bullmq';
import type { WorkerEnv } from '../config/env.js';
import { ProviderRegistry } from '../provider/provider.registry.js';
import { applyFailure } from './delivery-schedule.js';

type ClaimedDelivery = Prisma.DeliveryGetPayload<{ include: { channel: true; message: true } }>;

type Report = Extract<CircuitPermit, { allowed: true }>['report'];

const MAX_ERROR_MESSAGE_LENGTH = 500;

@Injectable()
export class DeliveryProcessor {
  private readonly logger = new Logger('DeliveryProcessor');

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: ProviderRegistry,
    private readonly circuits: CircuitBreaker,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  async process(job: Job<SendDeliveryJob>, token?: string): Promise<void> {
    const target = await this.findClaimable(job.data);

    if (!target) {
      this.skip(job.data.deliveryId);

      return;
    }

    if (!target.channel.enabled || target.channel.deletedAt) {
      return this.failUnavailable(job.data, target.messageId);
    }

    // 차단 여부는 선점 전에 확인한다. 보내지 않은 작업이 시도 횟수와 이력을 쓰면 안 된다.
    const permit = this.circuits.tryAcquire(target.channelId);

    if (!permit.allowed) {
      return this.defer(job, token, permit.retryAfterMs);
    }

    try {
      await this.attempt(job.data, permit.report);
    } finally {
      // 발송까지 가지 못했어도 시험 발송 자리는 반납한다. 이미 보고했다면 무시된다.
      permit.report('neutral');
    }
  }

  private async attempt(
    { deliveryId, organizationId }: SendDeliveryJob,
    report: Report,
  ): Promise<void> {
    const delivery = await this.claim(deliveryId, organizationId);

    if (!delivery) {
      this.skip(deliveryId);

      return;
    }

    const startedAt = Date.now();
    const result = await this.send(delivery);
    const transition = report(toCircuitOutcome(result));

    if (transition) {
      this.logger.warn(`Circuit ${transition} for channel ${delivery.channelId}`);
    }

    const status = await this.complete(delivery, result, Date.now() - startedAt);

    if (!status) {
      this.logger.warn(
        `Delivery ${deliveryId} was taken over before attempt ${delivery.attemptCount} finished; ` +
          `discarding its result (${result.ok ? 'SENT' : result.code})`,
      );

      return;
    }

    this.logger.log(
      `Delivery ${deliveryId} attempt ${delivery.attemptCount} ` +
        `${result.ok ? 'SENT' : `${status} (${result.code})`} via ${delivery.channel.type}`,
    );
  }

  /** 이미 다른 Worker가 처리했거나 종료된 Delivery다. 중복 작업은 조용히 건너뛴다. */
  private skip(deliveryId: string): void {
    this.logger.warn(`Delivery ${deliveryId} is not claimable; skipping`);
  }

  private findClaimable({ deliveryId, organizationId }: SendDeliveryJob) {
    return this.prisma.delivery.findFirst({
      where: claimable(deliveryId, organizationId),
      select: {
        channelId: true,
        messageId: true,
        channel: { select: { enabled: true, deletedAt: true } },
      },
    });
  }

  /** 비활성화되거나 삭제된 채널로는 보내지 않는다. 채널을 다시 켜면 수동 재시도할 수 있다. */
  private async failUnavailable(
    { deliveryId, organizationId }: SendDeliveryJob,
    messageId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.delivery.updateMany({
        where: claimable(deliveryId, organizationId),
        data: { status: 'FAILED', nextAttemptAt: null, lastErrorCode: 'CHANNEL_DISABLED' },
      });

      if (count === 0) {
        return;
      }

      await refreshMessageStatus(tx, messageId);
      await publishDeliveryWebhooks(tx, deliveryId, 'delivery.failed');
    });

    this.logger.warn(`Delivery ${deliveryId} FAILED (CHANNEL_DISABLED)`);
  }

  /**
   * 차단된 채널의 작업은 DB를 바꾸지 않고 BullMQ 작업 자체를 지연시킨다.
   * 새 작업을 등록하면 시도 횟수가 같아 jobId가 겹치고, BullMQ가 무시한다.
   */
  private async defer(
    job: Job<SendDeliveryJob>,
    token: string | undefined,
    retryAfterMs: number,
  ): Promise<never> {
    const deferrals = job.data.deferrals ?? 0;
    const delayMs = computeDeferDelayMs({
      deferrals,
      retryAfterMs,
      openMs: this.config.get('CIRCUIT_OPEN_MS', { infer: true }),
      maxMs: this.config.get('CIRCUIT_MAX_DEFER_MS', { infer: true }),
    });

    await job.updateData({ ...job.data, deferrals: deferrals + 1 });
    await job.moveToDelayed(Date.now() + delayMs, token);

    this.logger.debug(`Delivery ${job.data.deliveryId} deferred ${delayMs}ms (circuit open)`);

    throw new DelayedError();
  }

  /**
   * 조건부 UPDATE로 발송 권한을 선점한다. 영향 행이 0이면 다른 Worker가 처리 중이거나 이미 끝난 것이다.
   * PENDING도 허용하는 이유: Dispatcher가 QUEUED로 바꾸기 전에 Worker가 먼저 작업을 받을 수 있다.
   */
  private claim(deliveryId: string, organizationId: string): Promise<ClaimedDelivery | null> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.delivery.updateMany({
        where: claimable(deliveryId, organizationId),
        data: {
          status: 'SENDING',
          lockedAt: new Date(),
          nextAttemptAt: null,
          attemptCount: { increment: 1 },
        },
      });

      if (count === 0) {
        return null;
      }

      const delivery = await tx.delivery.findUniqueOrThrow({
        where: { id: deliveryId },
        include: { channel: true, message: true },
      });

      await tx.deliveryAttempt.create({
        data: { organizationId, deliveryId, attemptNumber: delivery.attemptCount },
      });

      await refreshMessageStatus(tx, delivery.messageId);

      return delivery;
    });
  }

  /** Provider 호출은 DB 트랜잭션 밖에서만 실행하고, 예외는 결과 타입으로 변환한다. */
  private async send(delivery: ClaimedDelivery): Promise<SendMessageResult> {
    try {
      const credentials = decryptJson<Record<string, string>>(
        delivery.channel.credentialsEnc,
        delivery.channel.keyVersion,
      );

      return await this.providers.get(delivery.channel.type as ChannelType).send({
        deliveryId: delivery.id,
        channelType: delivery.channel.type as ChannelType,
        credentials,
        config: (delivery.channel.config ?? {}) as Record<string, unknown>,
        to: delivery.recipient ? [delivery.recipient] : [],
        content: { subject: delivery.message.subject ?? undefined, text: delivery.message.body },
        signal: AbortSignal.timeout(this.config.get('SEND_TIMEOUT_MS', { infer: true })),
      });
    } catch (error) {
      return {
        ok: false,
        retryable: true,
        code: 'PROVIDER_EXCEPTION',
        message: error instanceof Error ? error.message : 'Unknown provider error',
      };
    }
  }

  /**
   * 결과를 한 트랜잭션으로 기록한다. 이 시도가 여전히 SENDING일 때만 반영하며,
   * Reconciler가 먼저 회수했다면 아무것도 덮어쓰지 않고 null을 반환한다.
   */
  private complete(
    delivery: ClaimedDelivery,
    result: SendMessageResult,
    durationMs: number,
  ): Promise<'SENT' | 'RETRY_WAIT' | 'FAILED' | null> {
    const finishedAt = new Date();

    return this.prisma.$transaction(async (tx) => {
      const status = result.ok
        ? await this.markSent(tx, delivery, result.providerMessageId, finishedAt)
        : await applyFailure(tx, delivery, result, {
            baseMs: this.config.get('RETRY_BASE_MS', { infer: true }),
            maxMs: this.config.get('RETRY_MAX_MS', { infer: true }),
          });

      if (!status) {
        return null;
      }

      await tx.deliveryAttempt.update({
        where: {
          deliveryId_attemptNumber: {
            deliveryId: delivery.id,
            attemptNumber: delivery.attemptCount,
          },
        },
        data: {
          status: toAttemptStatus(result),
          errorCode: result.ok ? null : result.code,
          errorMessage: result.ok ? null : result.message.slice(0, MAX_ERROR_MESSAGE_LENGTH),
          providerMessageId: result.ok ? (result.providerMessageId ?? null) : null,
          finishedAt,
          durationMs,
        },
      });

      await refreshMessageStatus(tx, delivery.messageId);

      return status;
    });
  }

  private async markSent(
    tx: Prisma.TransactionClient,
    delivery: ClaimedDelivery,
    providerMessageId: string | undefined,
    sentAt: Date,
  ): Promise<'SENT' | null> {
    const { count } = await tx.delivery.updateMany({
      where: { id: delivery.id, status: 'SENDING', attemptCount: delivery.attemptCount },
      data: {
        status: 'SENT',
        sentAt,
        providerMessageId: providerMessageId ?? null,
        lastErrorCode: null,
        lockedAt: null,
      },
    });

    if (count === 0) {
      return null;
    }

    await publishDeliveryWebhooks(tx, delivery.id, 'delivery.sent');

    return 'SENT';
  }
}

function claimable(deliveryId: string, organizationId: string): Prisma.DeliveryWhereInput {
  return {
    id: deliveryId,
    organizationId,
    status: { in: ['PENDING', 'QUEUED', 'RETRY_WAIT'] },
    // 재시도 대기 시간이 지나기 전에는 남아 있던 작업이 와도 발송하지 않는다.
    OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
    // 예약 시각 전에 작업이 오면 건너뛴다. 일찍 보내는 것은 되돌릴 수 없다.
    message: { OR: [{ scheduledAt: null }, { scheduledAt: { lte: new Date() } }] },
  };
}

/** 영구 실패(4xx 등)는 상대가 응답한 것이므로 장애로 세지 않는다. 429는 Retry-After로 따로 처리한다. */
function toCircuitOutcome(result: SendMessageResult): CircuitOutcome {
  if (result.ok) {
    return 'success';
  }

  if (result.rateLimited) {
    return 'neutral';
  }

  return result.retryable ? 'failure' : 'success';
}

function toAttemptStatus(result: SendMessageResult): AttemptStatus {
  if (result.ok) {
    return 'SUCCEEDED';
  }

  if (result.code === 'TIMEOUT') {
    return 'TIMED_OUT';
  }

  return result.retryable ? 'FAILED_RETRYABLE' : 'FAILED_PERMANENT';
}
