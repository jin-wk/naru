import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DeliverWebhookJob } from '@notifyhub/contracts';
import { type Prisma, PrismaService } from '@notifyhub/database';
import {
  decryptJson,
  postWebhook,
  signWebhook,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
  type WebhookResponse,
} from '@notifyhub/shared';
import type { Job } from 'bullmq';
import type { WorkerEnv } from '../config/env.js';
import { webhookRetryPolicy } from './webhook-policy.js';
import { applyWebhookFailure } from './webhook-schedule.js';

type ClaimedEvent = Prisma.WebhookEventGetPayload<{ include: { endpoint: true } }>;

@Injectable()
export class WebhookProcessor {
  private readonly logger = new Logger('WebhookProcessor');

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  async process(job: Job<DeliverWebhookJob>): Promise<void> {
    const { webhookEventId, organizationId } = job.data;

    await this.dropIfEndpointGone(webhookEventId, organizationId);

    const event = await this.claim(webhookEventId, organizationId);

    if (!event) {
      return;
    }

    const response = await this.send(event);
    const status = await this.complete(event, response);

    if (status) {
      this.logger.log(
        `Webhook ${event.id} attempt ${event.attemptCount} ` +
          `${response.ok ? 'DELIVERED' : `${status} (${response.code})`}`,
      );
    }
  }

  /** 삭제되거나 비활성화된 엔드포인트의 이벤트는 보내지 않고 끝낸다. 남겨두면 계속 다시 등록된다. */
  private async dropIfEndpointGone(id: string, organizationId: string): Promise<void> {
    await this.prisma.webhookEvent.updateMany({
      where: {
        id,
        organizationId,
        status: { in: ['PENDING', 'RETRY_WAIT'] },
        endpoint: { OR: [{ enabled: false }, { deletedAt: { not: null } }] },
      },
      data: { status: 'FAILED', nextAttemptAt: null, lastError: 'ENDPOINT_DISABLED' },
    });
  }

  private claim(id: string, organizationId: string): Promise<ClaimedEvent | null> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.webhookEvent.updateMany({
        where: {
          id,
          organizationId,
          status: { in: ['PENDING', 'RETRY_WAIT'] },
          OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
        },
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

      return tx.webhookEvent.findUniqueOrThrow({ where: { id }, include: { endpoint: true } });
    });
  }

  private async send(event: ClaimedEvent): Promise<WebhookResponse> {
    try {
      const { secret } = decryptJson<{ secret: string }>(
        event.endpoint.secretEnc,
        event.endpoint.keyVersion,
      );
      // 서명한 문자열을 그대로 보낸다. 시각은 시도마다 새로 찍는다.
      const body = JSON.stringify({
        id: event.id,
        type: event.eventType,
        createdAt: event.createdAt.toISOString(),
        data: event.payload,
      });
      const timestamp = Math.floor(Date.now() / 1000);

      return await postWebhook({
        url: event.endpoint.url,
        body,
        headers: {
          [WEBHOOK_TIMESTAMP_HEADER]: String(timestamp),
          [WEBHOOK_SIGNATURE_HEADER]: signWebhook(secret, timestamp, body),
        },
        timeoutMs: this.config.get('WEBHOOK_TIMEOUT_MS', { infer: true }),
        allowPrivate: this.config.get('ALLOW_PRIVATE_WEBHOOK_ENDPOINTS', { infer: true }),
      });
    } catch (error) {
      return {
        ok: false,
        code: 'WEBHOOK_EXCEPTION',
        message: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /** 이 시도가 여전히 SENDING일 때만 반영한다. Reconciler가 먼저 회수했으면 null이다. */
  private complete(
    event: ClaimedEvent,
    response: WebhookResponse,
  ): Promise<'DELIVERED' | 'RETRY_WAIT' | 'FAILED' | null> {
    return this.prisma.$transaction(async (tx) => {
      if (!response.ok) {
        return applyWebhookFailure(tx, event, response, webhookRetryPolicy(this.config));
      }

      const { count } = await tx.webhookEvent.updateMany({
        where: { id: event.id, status: 'SENDING', attemptCount: event.attemptCount },
        data: {
          status: 'DELIVERED',
          deliveredAt: new Date(),
          lockedAt: null,
          lastError: null,
          lastStatusCode: response.status,
        },
      });

      return count === 1 ? 'DELIVERED' : null;
    });
  }
}
