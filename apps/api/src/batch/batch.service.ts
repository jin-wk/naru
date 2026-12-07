import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type CreateBatchInput,
  type ErrorCode,
  type ListBatchesQuery,
  OUTBOX_EVENT_TYPES,
} from '@notifyhub/contracts';
import {
  type BatchProblem,
  insertBatch,
  Prisma,
  PrismaService,
  prepareBatch,
} from '@notifyhub/database';
import { hashRequest } from '@notifyhub/shared';
import { AppException } from '../common/app-exception.js';
import { claimKey, findReplay, isUniqueViolation } from '../message/idempotency.js';
import { type MessageScope, parseSchedule, unprocessable } from '../message/message.service.js';
import { UsageService } from '../usage/usage.service.js';

/** 접수할 수 없는 이유를 기존 응답 모양(400 형식 오류, 422 상태 오류)으로 바꾼다. */
function toException({ code, message, details }: BatchProblem): AppException {
  return code === 'VALIDATION'
    ? AppException.validation(message, details)
    : unprocessable(code as ErrorCode, message, details);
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
    const prepared = await prepareBatch(this.prisma, auth, input);

    if (!prepared.ok) {
      throw toException(prepared.problem);
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const keyId = idempotent ? await claimKey(tx, auth.organizationId, idempotent) : undefined;

        // 받는 사람이 없는 요청(Slack/Discord)은 채널로 가는 1건이다. 사용량도 1건으로 센다.
        await this.usage.reserve(tx, auth.organizationId, prepared.recipients.length);

        const batch = await insertBatch(
          tx,
          auth,
          { ...input, recipients: prepared.recipients },
          prepared.content,
          scheduledAt,
        );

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
