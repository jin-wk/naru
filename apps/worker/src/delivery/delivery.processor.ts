import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ChannelType, SendDeliveryJob } from '@notifyhub/contracts';
import { type AttemptStatus, type Prisma, PrismaService } from '@notifyhub/database';
import type { SendMessageResult } from '@notifyhub/provider-sdk';
import { decryptJson } from '@notifyhub/shared';
import type { Job } from 'bullmq';
import type { WorkerEnv } from '../config/env.js';
import { ProviderRegistry } from '../provider/provider.registry.js';
import { refreshMessageStatus } from './message-status.js';

type ClaimedDelivery = Prisma.DeliveryGetPayload<{ include: { channel: true; message: true } }>;

const MAX_ERROR_MESSAGE_LENGTH = 500;

@Injectable()
export class DeliveryProcessor {
  private readonly logger = new Logger('DeliveryProcessor');

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: ProviderRegistry,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  async process(job: Job<SendDeliveryJob>): Promise<void> {
    const { deliveryId, organizationId } = job.data;

    const delivery = await this.claim(deliveryId, organizationId);

    if (!delivery) {
      // 이미 다른 Worker가 처리했거나 종료된 Delivery다. 중복 작업은 조용히 건너뛴다.
      this.logger.warn(`Delivery ${deliveryId} is not claimable; skipping`);

      return;
    }

    const startedAt = Date.now();
    const result = await this.send(delivery);

    await this.complete(delivery, result, Date.now() - startedAt);

    this.logger.log(
      `Delivery ${deliveryId} ${result.ok ? 'SENT' : `FAILED (${result.code})`} via ${delivery.channel.type}`,
    );
  }

  /**
   * 조건부 UPDATE로 발송 권한을 선점한다. 영향 행이 0이면 다른 Worker가 처리 중이거나 이미 끝난 것이다.
   * PENDING도 허용하는 이유: Dispatcher가 QUEUED로 바꾸기 전에 Worker가 먼저 작업을 받을 수 있다.
   */
  private claim(deliveryId: string, organizationId: string): Promise<ClaimedDelivery | null> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.delivery.updateMany({
        where: {
          id: deliveryId,
          organizationId,
          status: { in: ['PENDING', 'QUEUED', 'RETRY_WAIT'] },
        },
        data: { status: 'SENDING', lockedAt: new Date(), attemptCount: { increment: 1 } },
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
   * Phase 2에는 재시도가 없다. 재시도 가능한 실패도 FAILED로 기록하고 분류(FAILED_RETRYABLE)만 남긴다.
   * 재시도와 백오프는 Phase 3에서 RETRY_WAIT로 이어 붙인다.
   */
  private async complete(
    delivery: ClaimedDelivery,
    result: SendMessageResult,
    durationMs: number,
  ): Promise<void> {
    const finishedAt = new Date();

    await this.prisma.$transaction(async (tx) => {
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

      await tx.delivery.update({
        where: { id: delivery.id },
        data: result.ok
          ? {
              status: 'SENT',
              sentAt: finishedAt,
              providerMessageId: result.providerMessageId ?? null,
              lastErrorCode: null,
              lockedAt: null,
            }
          : { status: 'FAILED', lastErrorCode: result.code, lockedAt: null },
      });

      await refreshMessageStatus(tx, delivery.messageId);
    });
  }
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
