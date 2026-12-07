import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type CreateMessageInput,
  ERROR_CODES,
  type ErrorCode,
  type ListMessagesQuery,
  MAX_SCHEDULE_DAYS,
  MESSAGE_LIMITS,
  OUTBOX_EVENT_TYPES,
} from '@notifyhub/contracts';
import {
  createEnqueueEvent,
  type MessageStatus,
  Prisma,
  PrismaService,
  refreshMessageStatus,
} from '@notifyhub/database';
import { hashRequest, renderTemplate } from '@notifyhub/shared';
import type { ApiKeyContext } from '../auth/auth.types.js';
import { AppException } from '../common/app-exception.js';
import { UsageService } from '../usage/usage.service.js';
import { claimKey, findReplay, isUniqueViolation } from './idempotency.js';

/** 어느 조직의 어느 프로젝트를 다루는지. API Key와 대시보드(Clerk) 호출이 함께 쓴다. */
export type MessageScope = Pick<ApiKeyContext, 'organizationId' | 'projectId'>;

const DELIVERY_SELECT = {
  id: true,
  channelId: true,
  // 삭제한 채널의 발송 이력도 이름을 보여줄 수 있게 함께 내려준다.
  channel: { select: { name: true, type: true } },
  recipient: true,
  status: true,
  attemptCount: true,
  nextAttemptAt: true,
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
  templateId: true,
  status: true,
  subject: true,
  body: true,
  metadata: true,
  scheduledAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.MessageSelect;

interface MessageContent {
  templateId?: string;
  subject?: string;
  body: string;
}

export function unprocessable(code: ErrorCode, message: string, details?: unknown): AppException {
  return new AppException(code, message, HttpStatus.UNPROCESSABLE_ENTITY, details);
}

const DAY_MS = 24 * 60 * 60_000;

const STATES = {
  succeeded: ['COMPLETED'],
  failed: ['FAILED', 'PARTIALLY_FAILED'],
  in_progress: ['PENDING', 'PROCESSING'],
} satisfies Record<string, MessageStatus[]>;

/** 예약 시각이 아직 오지 않은 메시지. 상태는 PENDING이지만 진행 중으로 세지 않는다. */
const waitingForSchedule = (now: Date): Prisma.MessageWhereInput => ({
  status: 'PENDING',
  scheduledAt: { gt: now },
});

function stateFilter(state: NonNullable<ListMessagesQuery['state']>): Prisma.MessageWhereInput {
  const now = new Date();

  if (state === 'scheduled') {
    return waitingForSchedule(now);
  }

  // NOT으로 쓰면 scheduledAt이 NULL인 행이 SQL의 NULL 비교로 함께 빠진다.
  if (state === 'in_progress') {
    return {
      status: { in: STATES.in_progress },
      OR: [{ scheduledAt: null }, { scheduledAt: { lte: now } }],
    };
  }

  return { status: { in: STATES[state] } };
}

function messageFilters(
  { state, channelId, q, batchId, excludeBatch }: ListMessagesQuery,
  cursor: { id: string; createdAt: Date } | null,
): Prisma.MessageWhereInput[] {
  const filters: Prisma.MessageWhereInput[] = [];

  if (batchId) {
    filters.push({ batchId });
  } else if (excludeBatch) {
    filters.push({ batchId: null });
  }

  if (state) {
    filters.push(stateFilter(state));
  }

  if (channelId) {
    filters.push({ deliveries: { some: { channelId } } });
  }

  if (q) {
    const contains = { contains: q, mode: 'insensitive' as const };

    filters.push({
      OR: [
        { id: q },
        { subject: contains },
        { body: contains },
        { deliveries: { some: { recipient: contains } } },
      ],
    });
  }

  if (cursor) {
    filters.push({
      OR: [
        { createdAt: { lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { lt: cursor.id } },
      ],
    });
  }

  return filters;
}

@Injectable()
export class MessageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usage: UsageService,
  ) {}

  /**
   * Message, Delivery, OutboxEvent를 한 트랜잭션으로 저장한다.
   * 큐 등록은 API가 하지 않고 Worker의 Outbox Dispatcher가 담당한다.
   * Idempotency-Key가 있으면 키와 응답도 같은 트랜잭션에 남겨 중복 생성을 막는다.
   */
  async create(auth: MessageScope, input: CreateMessageInput, idempotencyKey?: string) {
    const idempotent = idempotencyKey
      ? { projectId: auth.projectId, key: idempotencyKey, requestHash: hashRequest(input) }
      : undefined;

    if (idempotent) {
      const replay = await findReplay(this.prisma, idempotent);

      if (replay !== undefined) {
        return replay;
      }
    }

    // 여기서 실패하면 Idempotency-Key를 쓰지 않으므로 고쳐서 같은 키로 다시 보낼 수 있다.
    // 예약 시각은 재생 확인 뒤에 검사한다. 시각이 지난 뒤 같은 키로 다시 보내도 처음 응답을 돌려준다.
    const scheduledAt = parseSchedule(input.scheduledAt);
    const channels = await this.loadChannels(auth, input);
    const content = await this.resolveContent(auth, input);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const keyId = idempotent ? await claimKey(tx, auth.organizationId, idempotent) : undefined;

        // 상한을 넘으면 키도 함께 롤백된다. 상한이 풀린 뒤 같은 키로 다시 보낼 수 있다.
        await this.usage.reserve(tx, auth.organizationId, input.targets.length);

        const message = await this.insertMessage(tx, auth, input, content, channels, scheduledAt);

        if (keyId) {
          await tx.idempotencyKey.update({
            where: { id: keyId },
            data: {
              messageId: message.id,
              responseStatus: HttpStatus.ACCEPTED,
              responseBody: JSON.parse(JSON.stringify(message)) as Prisma.InputJsonValue,
            },
          });
        }

        return message;
      });
    } catch (error) {
      // 유니크 위반은 트랜잭션을 중단시키므로 밖에서 먼저 커밋된 요청의 응답을 찾는다.
      if (idempotent && isUniqueViolation(error)) {
        const replay = await findReplay(this.prisma, idempotent);

        if (replay !== undefined) {
          return replay;
        }
      }

      throw error;
    }
  }

  /**
   * 최종 실패한 Delivery를 다시 발송한다. 시도 번호는 이어지고(이력 보존), 재시도 예산은 새로 받는다.
   * 삭제되거나 비활성화된 채널의 Delivery는 대상에서 제외한다.
   */
  async retry(auth: MessageScope, messageId: string) {
    await this.get(auth, messageId);

    const retried = await this.prisma.$transaction(async (tx) => {
      const failed = await tx.delivery.findMany({
        where: {
          messageId,
          organizationId: auth.organizationId,
          status: 'FAILED',
          channel: { enabled: true, deletedAt: null },
        },
        include: { channel: { select: { type: true } } },
        orderBy: { id: 'asc' },
      });

      let count = 0;

      for (const delivery of failed) {
        // 동시에 들어온 재시도 요청 중 하나만 전이에 성공한다.
        const updated = await tx.delivery.updateMany({
          where: { id: delivery.id, status: 'FAILED', queueEpoch: delivery.queueEpoch },
          data: {
            status: 'PENDING',
            queueEpoch: delivery.queueEpoch + 1,
            retryFloor: delivery.attemptCount,
            nextAttemptAt: null,
            lastErrorCode: null,
          },
        });

        if (updated.count === 1) {
          await createEnqueueEvent(tx, { ...delivery, queueEpoch: delivery.queueEpoch + 1 });
          count += 1;
        }
      }

      if (count > 0) {
        await refreshMessageStatus(tx, messageId);
      }

      return count;
    });

    if (retried === 0) {
      throw AppException.conflict('The message has no failed delivery that can be retried');
    }

    return this.get(auth, messageId);
  }

  /**
   * 예약 시각 전의 메시지를 취소한다. 아직 꺼내지 않은 Outbox 이벤트는 지우고,
   * 이미 큐에 들어간 작업은 Worker가 꺼내도 CANCELED라 보내지 않는다.
   */
  async cancel(auth: MessageScope, messageId: string) {
    const message = await this.get(auth, messageId);

    if (!message.scheduledAt || message.scheduledAt <= new Date()) {
      throw AppException.conflict('Only a scheduled message can be canceled before its send time');
    }

    const canceled = await this.prisma.$transaction(async (tx) => {
      const ids = message.deliveries.map((delivery) => delivery.id);
      const { count } = await tx.delivery.updateMany({
        where: { id: { in: ids }, status: { in: ['PENDING', 'QUEUED'] } },
        data: { status: 'CANCELED', nextAttemptAt: null },
      });

      if (count === 0) {
        return false;
      }

      // 보내지 않기로 했으니 접수한 달의 사용량에서 뺀다.
      await this.usage.release(tx, auth.organizationId, count, message.createdAt);

      // 처리 중(PROCESSING)인 이벤트는 Dispatcher가 잡고 있으므로 건드리지 않는다.
      await tx.outboxEvent.deleteMany({
        where: {
          type: OUTBOX_EVENT_TYPES.deliveryEnqueue,
          aggregateId: { in: ids },
          status: 'PENDING',
        },
      });
      await refreshMessageStatus(tx, messageId);

      return true;
    });

    if (!canceled) {
      throw AppException.conflict('The message has no delivery that can be canceled');
    }

    return this.get(auth, messageId);
  }

  private async insertMessage(
    tx: Prisma.TransactionClient,
    auth: MessageScope,
    input: CreateMessageInput,
    content: MessageContent,
    channels: Map<string, string>,
    scheduledAt: Date | undefined,
  ) {
    const message = await tx.message.create({
      data: {
        organizationId: auth.organizationId,
        projectId: auth.projectId,
        ...content,
        scheduledAt,
        metadata: input.metadata as Prisma.InputJsonValue | undefined,
        deliveries: {
          create: input.targets.map((target) => ({
            organizationId: auth.organizationId,
            channelId: target.channelId,
            recipient: target.to ?? '',
          })),
        },
      },
      select: {
        ...MESSAGE_SELECT,
        deliveries: { select: { ...DELIVERY_SELECT, queueEpoch: true } },
      },
    });

    // 예약은 Outbox의 availableAt으로 기다린다. 대기가 DB에 있으므로 Valkey가 비워져도 남는다.
    for (const delivery of message.deliveries) {
      await createEnqueueEvent(
        tx,
        {
          ...delivery,
          organizationId: auth.organizationId,
          channel: { type: channels.get(delivery.channelId) ?? 'EMAIL' },
        },
        scheduledAt,
      );
    }

    return {
      ...message,
      deliveries: message.deliveries.map(({ queueEpoch: _, ...delivery }) => delivery),
    };
  }

  async list(auth: MessageScope, query: ListMessagesQuery) {
    const scope = { organizationId: auth.organizationId, projectId: auth.projectId };
    // 커서의 위치를 값으로 비교한다. 커서 메시지의 상태가 바뀌어 필터에서 빠져도 건너뛰는 항목이 없다.
    const cursor = query.cursor
      ? await this.prisma.message.findFirst({
          where: { ...scope, id: query.cursor },
          select: { id: true, createdAt: true },
        })
      : null;

    if (query.cursor && !cursor) {
      return { data: [], nextCursor: null };
    }

    const rows = await this.prisma.message.findMany({
      where: { ...scope, AND: messageFilters(query, cursor) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      select: { ...MESSAGE_SELECT, deliveries: { select: DELIVERY_SELECT } },
    });

    const hasMore = rows.length > query.limit;
    const data = hasMore ? rows.slice(0, query.limit) : rows;

    return { data, nextCursor: hasMore ? (data.at(-1)?.id ?? null) : null };
  }

  async get(auth: MessageScope, messageId: string) {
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

  /** 템플릿은 접수 시점에 치환해 저장한다. 이후에 템플릿을 고쳐도 보낼 내용은 바뀌지 않는다. */
  private async resolveContent(
    auth: MessageScope,
    input: CreateMessageInput,
  ): Promise<MessageContent> {
    if (!input.templateId) {
      return { subject: input.subject, body: input.text as string };
    }

    const template = await this.prisma.template.findFirst({
      where: {
        id: input.templateId,
        organizationId: auth.organizationId,
        projectId: auth.projectId,
      },
    });

    if (!template) {
      throw unprocessable(
        ERROR_CODES.TEMPLATE_NOT_AVAILABLE,
        'The template does not exist or belongs to another project',
      );
    }

    const rendered = renderTemplate(template, input.variables ?? {});

    if (!rendered.ok) {
      throw unprocessable(
        ERROR_CODES.TEMPLATE_VARIABLES_MISSING,
        `Missing template variables: ${rendered.missing.join(', ')}`,
        rendered.missing.map((name) => ({ path: ['variables', name], message: 'is required' })),
      );
    }

    const { subject, body } = rendered;

    if (!body.trim() || body.length > MESSAGE_LIMITS.text) {
      throw unprocessable(
        ERROR_CODES.TEMPLATE_RENDER_INVALID,
        `The rendered body must be 1-${MESSAGE_LIMITS.text} characters`,
      );
    }

    if (subject && subject.length > MESSAGE_LIMITS.subject) {
      throw unprocessable(
        ERROR_CODES.TEMPLATE_RENDER_INVALID,
        `The rendered subject must be at most ${MESSAGE_LIMITS.subject} characters`,
      );
    }

    return { templateId: template.id, subject: subject ?? undefined, body };
  }

  private async loadChannels(auth: MessageScope, input: CreateMessageInput) {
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

/** 예약 시각은 미래이고 MAX_SCHEDULE_DAYS 안이어야 한다. 지난 시각을 즉시 발송으로 바꾸지 않는다. */
export function parseSchedule(value: string | undefined): Date | undefined {
  if (value === undefined) {
    return undefined;
  }

  const scheduledAt = new Date(value);
  const now = Date.now();

  if (scheduledAt.getTime() <= now) {
    throw AppException.validation('scheduledAt must be in the future', [
      { path: ['scheduledAt'], message: 'must be in the future' },
    ]);
  }

  if (scheduledAt.getTime() > now + MAX_SCHEDULE_DAYS * DAY_MS) {
    throw AppException.validation(`scheduledAt must be within ${MAX_SCHEDULE_DAYS} days`, [
      { path: ['scheduledAt'], message: `must be within ${MAX_SCHEDULE_DAYS} days` },
    ]);
  }

  return scheduledAt;
}
