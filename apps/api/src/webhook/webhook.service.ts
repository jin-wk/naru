import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  CreateWebhookInput,
  ListWebhookEventsQuery,
  UpdateWebhookInput,
} from '@notifyhub/contracts';
import { createWebhookEnqueueEvent, type Prisma, PrismaService } from '@notifyhub/database';
import {
  assertWebhookTarget,
  CURRENT_KEY_VERSION,
  encryptJson,
  WebhookTargetError,
} from '@notifyhub/shared';
import { AppException } from '../common/app-exception.js';
import { assertProjectInOrganization } from '../common/project.js';
import type { ApiEnv } from '../config/env.js';

const ENDPOINT_FIELDS = {
  id: true,
  projectId: true,
  url: true,
  events: true,
  enabled: true,
  createdAt: true,
} satisfies Prisma.WebhookEndpointSelect;

const EVENT_FIELDS = {
  id: true,
  endpointId: true,
  eventType: true,
  payload: true,
  status: true,
  attemptCount: true,
  nextAttemptAt: true,
  lastStatusCode: true,
  lastError: true,
  createdAt: true,
  deliveredAt: true,
} satisfies Prisma.WebhookEventSelect;

@Injectable()
export class WebhookService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<ApiEnv, true>,
  ) {}

  /** 서명 secret은 이 응답에서만 원문으로 돌려준다. */
  async create(organizationId: string, input: CreateWebhookInput) {
    await assertProjectInOrganization(this.prisma, organizationId, input.projectId);
    await this.assertTarget(input.url);

    const secret = `whsec_${randomBytes(32).toString('base64url')}`;
    const endpoint = await this.prisma.webhookEndpoint.create({
      data: {
        organizationId,
        projectId: input.projectId,
        url: input.url,
        events: input.events,
        secretEnc: new Uint8Array(encryptJson({ secret })),
        keyVersion: CURRENT_KEY_VERSION,
      },
      select: ENDPOINT_FIELDS,
    });

    return { ...endpoint, secret };
  }

  async list(organizationId: string, projectId: string) {
    await assertProjectInOrganization(this.prisma, organizationId, projectId);

    const data = await this.prisma.webhookEndpoint.findMany({
      where: { organizationId, projectId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: ENDPOINT_FIELDS,
    });

    return { data };
  }

  /** 서명 secret은 그대로다. Worker는 보낼 때 주소를 읽으므로 대기 중인 이벤트도 새 주소로 간다. */
  async update(organizationId: string, webhookId: string, input: UpdateWebhookInput) {
    const where = { id: webhookId, organizationId, deletedAt: null };
    const endpoint = await this.prisma.webhookEndpoint.findFirst({ where, select: { id: true } });

    if (!endpoint) {
      throw AppException.notFound('Webhook not found');
    }

    if (input.url) {
      await this.assertTarget(input.url);
    }

    // 주소를 검사하는 동안 삭제됐으면 바꾸지 않는다.
    const [updated] = await this.prisma.webhookEndpoint.updateManyAndReturn({
      where,
      data: { url: input.url, events: input.events },
      select: ENDPOINT_FIELDS,
    });

    if (!updated) {
      throw AppException.notFound('Webhook not found');
    }

    return updated;
  }

  /** 이력을 남기기 위해 표시만 한다. 대기 중인 이벤트는 Worker가 보내지 않고 FAILED로 끝낸다. */
  async remove(organizationId: string, webhookId: string): Promise<void> {
    const { count } = await this.prisma.webhookEndpoint.updateMany({
      where: { id: webhookId, organizationId, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    if (count === 0) {
      throw AppException.notFound('Webhook not found');
    }
  }

  /** 삭제한 엔드포인트의 이력도 조회할 수 있다. */
  async listEvents(organizationId: string, webhookId: string, query: ListWebhookEventsQuery) {
    const endpoint = await this.prisma.webhookEndpoint.findFirst({
      where: { id: webhookId, organizationId },
      select: { id: true },
    });

    if (!endpoint) {
      throw AppException.notFound('Webhook not found');
    }

    const rows = await this.prisma.webhookEvent.findMany({
      where: { organizationId, endpointId: webhookId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      select: EVENT_FIELDS,
    });

    const hasMore = rows.length > query.limit;
    const data = hasMore ? rows.slice(0, query.limit) : rows;

    return { data, nextCursor: hasMore ? (data.at(-1)?.id ?? null) : null };
  }

  /** 최종 실패한 이벤트를 다시 전달한다. 시도 번호는 이어지고 재시도 예산은 새로 받는다. */
  async redeliver(organizationId: string, eventId: string) {
    const event = await this.prisma.webhookEvent.findFirst({
      where: { id: eventId, organizationId },
      include: { endpoint: { select: { enabled: true, deletedAt: true } } },
    });

    if (!event) {
      throw AppException.notFound('Webhook event not found');
    }

    if (!event.endpoint.enabled || event.endpoint.deletedAt) {
      throw AppException.conflict('The webhook endpoint is deleted or disabled');
    }

    const redelivered = await this.prisma.$transaction(async (tx) => {
      // 동시에 들어온 요청 중 하나만 전이에 성공한다.
      const { count } = await tx.webhookEvent.updateMany({
        where: { id: eventId, status: 'FAILED', queueEpoch: event.queueEpoch },
        data: {
          status: 'PENDING',
          queueEpoch: event.queueEpoch + 1,
          retryFloor: event.attemptCount,
          nextAttemptAt: null,
          lastError: null,
          lastStatusCode: null,
        },
      });

      if (count === 1) {
        await createWebhookEnqueueEvent(tx, { ...event, queueEpoch: event.queueEpoch + 1 });
      }

      return count === 1;
    });

    if (!redelivered) {
      throw AppException.conflict('Only a failed webhook event can be redelivered');
    }

    return this.prisma.webhookEvent.findUniqueOrThrow({
      where: { id: eventId },
      select: EVENT_FIELDS,
    });
  }

  private async assertTarget(url: string): Promise<void> {
    try {
      await assertWebhookTarget(url, {
        allowPrivate: this.config.get('ALLOW_PRIVATE_WEBHOOK_ENDPOINTS', { infer: true }),
      });
    } catch (error) {
      if (error instanceof WebhookTargetError) {
        throw AppException.validation(error.message, [{ path: ['url'], code: error.code }]);
      }

      throw error;
    }
  }
}
