import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type CreateBatchInput,
  ERROR_CODES,
  type ListBatchesQuery,
  MESSAGE_LIMITS,
  OUTBOX_EVENT_TYPES,
} from '@notifyhub/contracts';
import { Prisma, PrismaService } from '@notifyhub/database';
import { hashRequest, renderTemplate } from '@notifyhub/shared';
import { AppException } from '../common/app-exception.js';
import { claimKey, findReplay, isUniqueViolation } from '../message/idempotency.js';
import { type MessageScope, parseSchedule, unprocessable } from '../message/message.service.js';
import { UsageService } from '../usage/usage.service.js';

/** 검증 오류를 한 응답에 담는 최대 개수. 1000명이 모두 틀려도 응답이 커지지 않게 한다. */
const MAX_REPORTED_ERRORS = 20;

interface Content {
  templateId?: string;
  subject?: string;
  body: string;
}

@Injectable()
export class BatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usage: UsageService,
  ) {}

  /**
   * 요청과 Outbox 이벤트 하나만 저장한다. Message는 Worker가 나눠서 만든다.
   * 받는 사람 전원의 오류(채널, 주소, 템플릿 변수)는 저장 전에 한꺼번에 알려, 일부만 접수되는 일이 없게 한다.
   */
  async create(auth: MessageScope, input: CreateBatchInput, idempotencyKey?: string) {
    const idempotent = idempotencyKey
      ? { projectId: auth.projectId, key: idempotencyKey, requestHash: hashRequest(input) }
      : undefined;

    if (idempotent) {
      const replay = await findReplay(this.prisma, idempotent);

      if (replay !== undefined) {
        return replay;
      }
    }

    const scheduledAt = parseSchedule(input.scheduledAt);
    await this.checkChannel(auth, input);
    const content = await this.resolveContent(auth, input);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const keyId = idempotent ? await claimKey(tx, auth.organizationId, idempotent) : undefined;

        await this.usage.reserve(tx, auth.organizationId, input.recipients.length);

        const batch = await tx.batch.create({
          data: {
            organizationId: auth.organizationId,
            projectId: auth.projectId,
            channelId: input.channelId,
            ...content,
            variables: input.variables as Prisma.InputJsonValue | undefined,
            recipients: input.recipients as Prisma.InputJsonValue,
            metadata: input.metadata as Prisma.InputJsonValue | undefined,
            scheduledAt,
            total: input.recipients.length,
          },
        });

        // 예약은 펼치는 시점을 미룬다. 대기가 DB에 있어 Valkey와 무관하다.
        await tx.outboxEvent.create({
          data: {
            organizationId: auth.organizationId,
            type: OUTBOX_EVENT_TYPES.batchExpand,
            aggregateId: batch.id,
            payload: { batchId: batch.id, organizationId: auth.organizationId },
            availableAt: scheduledAt ?? new Date(),
          },
        });

        const response = toView(batch, {});

        if (keyId) {
          await tx.idempotencyKey.update({
            where: { id: keyId },
            data: {
              responseStatus: HttpStatus.ACCEPTED,
              responseBody: JSON.parse(JSON.stringify(response)) as Prisma.InputJsonValue,
            },
          });
        }

        return response;
      });
    } catch (error) {
      if (idempotent && isUniqueViolation(error)) {
        const replay = await findReplay(this.prisma, idempotent);

        if (replay !== undefined) {
          return replay;
        }
      }

      throw error;
    }
  }

  async list(auth: MessageScope, query: ListBatchesQuery) {
    const scope = { organizationId: auth.organizationId, projectId: auth.projectId };
    const cursor = query.cursor
      ? await this.prisma.batch.findFirst({
          where: { ...scope, id: query.cursor },
          select: { id: true, createdAt: true },
        })
      : null;

    if (query.cursor && !cursor) {
      return { data: [], nextCursor: null };
    }

    const rows = await this.prisma.batch.findMany({
      where: cursor
        ? {
            ...scope,
            OR: [
              { createdAt: { lt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { lt: cursor.id } },
            ],
          }
        : scope,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      // 받는 사람 목록(최대 1000명)은 목록에서 읽지 않는다.
      omit: { recipients: true },
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const grouped = await this.prisma.message.groupBy({
      by: ['batchId', 'status'],
      where: { batchId: { in: page.map((batch) => batch.id) } },
      _count: { _all: true },
    });

    return {
      data: page.map((batch) =>
        toView(
          batch,
          Object.fromEntries(
            grouped
              .filter((group) => group.batchId === batch.id)
              .map((group) => [group.status, group._count._all]),
          ),
        ),
      ),
      nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async get(auth: MessageScope, batchId: string) {
    const batch = await this.prisma.batch.findFirst({
      where: { id: batchId, organizationId: auth.organizationId, projectId: auth.projectId },
    });

    if (!batch) {
      throw AppException.notFound('Batch not found');
    }

    // 진행 상황은 Message에서 매번 센다. Delivery가 끝날 때마다 Batch 행을 갱신하면 그 행에 쓰기가 몰린다.
    const grouped = await this.prisma.message.groupBy({
      by: ['status'],
      where: { batchId },
      _count: { _all: true },
    });

    return toView(
      batch,
      Object.fromEntries(grouped.map((group) => [group.status, group._count._all])),
    );
  }

  /**
   * 예약 시각 전의 Batch를 취소한다. 예약은 시각이 되어야 펼치므로 이 시점에는 Message가 없다.
   * Dispatcher가 이미 이벤트를 잡았더라도 펼치기가 같은 잠금 아래에서 canceledAt을 보고 멈춘다.
   */
  async cancel(auth: MessageScope, batchId: string) {
    await this.get(auth, batchId);

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM batch WHERE id = ${batchId} FOR UPDATE`;

      const batch = await tx.batch.findUniqueOrThrow({ where: { id: batchId } });

      if (batch.canceledAt) {
        throw AppException.conflict('The batch is already canceled');
      }

      if (!batch.scheduledAt || batch.scheduledAt <= new Date() || batch.expandedCount > 0) {
        throw AppException.conflict('Only a scheduled batch can be canceled before its send time');
      }

      await tx.batch.update({ where: { id: batchId }, data: { canceledAt: new Date() } });
      await this.usage.release(tx, auth.organizationId, batch.total, batch.createdAt);
      await tx.outboxEvent.deleteMany({
        where: { type: OUTBOX_EVENT_TYPES.batchExpand, aggregateId: batchId, status: 'PENDING' },
      });
    });

    return this.get(auth, batchId);
  }

  private async checkChannel(auth: MessageScope, input: CreateBatchInput): Promise<void> {
    const channel = await this.prisma.channel.findFirst({
      where: {
        id: input.channelId,
        organizationId: auth.organizationId,
        projectId: auth.projectId,
        enabled: true,
        deletedAt: null,
      },
      select: { type: true },
    });

    if (!channel) {
      throw new AppException(
        ERROR_CODES.CHANNEL_NOT_AVAILABLE,
        'The channel does not exist, is disabled, or belongs to another project',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { channelIds: [input.channelId] },
      );
    }

    if (channel.type === 'EMAIL') {
      const invalid = input.recipients
        .map((recipient, index) => ({ recipient, index }))
        .filter(({ recipient }) => !recipient.to.includes('@'));

      if (invalid.length > 0) {
        throw AppException.validation(
          'Email recipients require a valid address in "to"',
          invalid
            .slice(0, MAX_REPORTED_ERRORS)
            .map(({ index }) => ({ path: ['recipients', String(index), 'to'] })),
        );
      }
    }
  }

  /**
   * 템플릿은 접수 시점의 원문을 Batch에 남기고, 받는 사람마다 치환해 본다.
   * 하나라도 안 되면 전체를 거절한다(저장하지 않으므로 같은 Idempotency-Key로 고쳐서 다시 보낼 수 있다).
   */
  private async resolveContent(auth: MessageScope, input: CreateBatchInput): Promise<Content> {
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

    const missing: { path: string[]; message: string }[] = [];
    const invalid: { path: string[]; message: string }[] = [];

    input.recipients.forEach((recipient, index) => {
      const rendered = renderTemplate(template, { ...input.variables, ...recipient.variables });

      if (!rendered.ok) {
        for (const name of rendered.missing) {
          missing.push({
            path: ['recipients', String(index), 'variables', name],
            message: 'is required',
          });
        }

        return;
      }

      if (
        !rendered.body.trim() ||
        rendered.body.length > MESSAGE_LIMITS.text ||
        (rendered.subject && rendered.subject.length > MESSAGE_LIMITS.subject)
      ) {
        invalid.push({
          path: ['recipients', String(index)],
          message: `rendered body must be 1-${MESSAGE_LIMITS.text} and subject at most ${MESSAGE_LIMITS.subject} characters`,
        });
      }
    });

    if (missing.length > 0) {
      throw unprocessable(
        ERROR_CODES.TEMPLATE_VARIABLES_MISSING,
        `Template variables are missing for ${missing.length} value(s)`,
        missing.slice(0, MAX_REPORTED_ERRORS),
      );
    }

    if (invalid.length > 0) {
      throw unprocessable(
        ERROR_CODES.TEMPLATE_RENDER_INVALID,
        `The rendered content is invalid for ${invalid.length} recipient(s)`,
        invalid.slice(0, MAX_REPORTED_ERRORS),
      );
    }

    return { templateId: template.id, subject: template.subject ?? undefined, body: template.body };
  }
}

type Counts = Partial<Record<string, number>>;

interface BatchRow {
  id: string;
  subject: string | null;
  body: string;
  channelId: string;
  templateId: string | null;
  scheduledAt: Date | null;
  total: number;
  expandedCount: number;
  canceledAt: Date | null;
  createdAt: Date;
}

/** 목록처럼 받는 사람 전체를 내려주지 않는다. 상태는 저장하지 않고 읽을 때 계산한다. */
function toView(batch: BatchRow, counts: Counts) {
  const messages = {
    pending: (counts.PENDING ?? 0) + (counts.PROCESSING ?? 0),
    completed: counts.COMPLETED ?? 0,
    failed: (counts.FAILED ?? 0) + (counts.PARTIALLY_FAILED ?? 0),
  };

  return {
    id: batch.id,
    // 목록에서 알아볼 수 있게 제목이나 본문 앞부분만 내려준다. 템플릿이면 치환 전 원문이다.
    title: (batch.subject ?? batch.body).slice(0, 80),
    status: statusOf(batch, messages),
    channelId: batch.channelId,
    templateId: batch.templateId,
    total: batch.total,
    expanded: batch.expandedCount,
    messages,
    scheduledAt: batch.scheduledAt,
    canceledAt: batch.canceledAt,
    createdAt: batch.createdAt,
  };
}

function statusOf(batch: BatchRow, messages: { pending: number; failed: number }): string {
  if (batch.canceledAt) {
    return 'CANCELED';
  }

  if (batch.expandedCount < batch.total) {
    return batch.scheduledAt && batch.scheduledAt > new Date() ? 'SCHEDULED' : 'EXPANDING';
  }

  if (messages.pending > 0) {
    return 'PROCESSING';
  }

  return messages.failed > 0 ? 'COMPLETED_WITH_FAILURES' : 'COMPLETED';
}
