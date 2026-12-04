import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type CreateMessageInput,
  type DeliveryEnqueuePayload,
  ERROR_CODES,
  type ListMessagesQuery,
  OUTBOX_EVENT_TYPES,
} from '@notifyhub/contracts';
import { type Prisma, PrismaService } from '@notifyhub/database';
import type { ApiKeyContext } from '../auth/auth.types.js';
import { AppException } from '../common/app-exception.js';

const DELIVERY_SELECT = {
  id: true,
  channelId: true,
  recipient: true,
  status: true,
  attemptCount: true,
  providerMessageId: true,
  lastErrorCode: true,
  sentAt: true,
  createdAt: true,
} satisfies Prisma.DeliverySelect;

const ATTEMPT_SELECT = {
  attemptNumber: true,
  status: true,
  errorCode: true,
  errorMessage: true,
  providerMessageId: true,
  startedAt: true,
  finishedAt: true,
  durationMs: true,
} satisfies Prisma.DeliveryAttemptSelect;

const MESSAGE_SELECT = {
  id: true,
  projectId: true,
  status: true,
  subject: true,
  body: true,
  metadata: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.MessageSelect;

@Injectable()
export class MessageService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Message, Delivery, OutboxEvent를 한 트랜잭션으로 저장한다.
   * 큐 등록은 API가 하지 않고 Worker의 Outbox Dispatcher가 담당한다.
   */
  async create(auth: ApiKeyContext, input: CreateMessageInput) {
    const channels = await this.loadChannels(auth, input);

    const message = await this.prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: {
          organizationId: auth.organizationId,
          projectId: auth.projectId,
          subject: input.subject,
          body: input.text,
          metadata: input.metadata as Prisma.InputJsonValue | undefined,
          deliveries: {
            create: input.targets.map((target) => ({
              organizationId: auth.organizationId,
              channelId: target.channelId,
              recipient: target.to ?? '',
            })),
          },
        },
        select: { ...MESSAGE_SELECT, deliveries: { select: DELIVERY_SELECT } },
      });

      await tx.outboxEvent.createMany({
        data: created.deliveries.map((delivery) => {
          const payload: DeliveryEnqueuePayload = {
            deliveryId: delivery.id,
            organizationId: auth.organizationId,
            channelType: channels.get(delivery.channelId) ?? 'EMAIL',
            queueEpoch: 0,
            attemptCount: 0,
          };

          return {
            organizationId: auth.organizationId,
            type: OUTBOX_EVENT_TYPES.deliveryEnqueue,
            aggregateId: delivery.id,
            payload,
          };
        }),
      });

      return created;
    });

    return message;
  }

  async list(auth: ApiKeyContext, query: ListMessagesQuery) {
    const rows = await this.prisma.message.findMany({
      where: { organizationId: auth.organizationId, projectId: auth.projectId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      select: { ...MESSAGE_SELECT, deliveries: { select: DELIVERY_SELECT } },
    });

    const hasMore = rows.length > query.limit;
    const data = hasMore ? rows.slice(0, query.limit) : rows;

    return { data, nextCursor: hasMore ? (data.at(-1)?.id ?? null) : null };
  }

  async get(auth: ApiKeyContext, messageId: string) {
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, organizationId: auth.organizationId, projectId: auth.projectId },
      select: {
        ...MESSAGE_SELECT,
        deliveries: {
          select: {
            ...DELIVERY_SELECT,
            attempts: { select: ATTEMPT_SELECT, orderBy: { attemptNumber: 'asc' } },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!message) {
      throw AppException.notFound('Message not found');
    }

    return message;
  }

  private async loadChannels(auth: ApiKeyContext, input: CreateMessageInput) {
    const channelIds = [...new Set(input.targets.map((target) => target.channelId))];

    const channels = await this.prisma.channel.findMany({
      where: {
        id: { in: channelIds },
        organizationId: auth.organizationId,
        projectId: auth.projectId,
        enabled: true,
        deletedAt: null,
      },
      select: { id: true, type: true },
    });

    const typeById = new Map(channels.map((channel) => [channel.id, channel.type]));
    const missing = channelIds.filter((id) => !typeById.has(id));

    if (missing.length > 0) {
      throw new AppException(
        ERROR_CODES.CHANNEL_NOT_AVAILABLE,
        'One or more channels do not exist, are disabled, or belong to another project',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { channelIds: missing },
      );
    }

    const invalidEmailTargets = input.targets
      .map((target, index) => ({ target, index }))
      .filter(
        ({ target }) => typeById.get(target.channelId) === 'EMAIL' && !target.to?.includes('@'),
      );

    if (invalidEmailTargets.length > 0) {
      throw AppException.validation(
        'Email targets require a valid recipient address in "to"',
        invalidEmailTargets.map(({ index }) => ({ path: ['targets', String(index), 'to'] })),
      );
    }

    return typeById;
  }
}
