// API와 Worker가 함께 쓰는 대량 발송 접수. 같은 규칙을 두 곳에서 구현하지 않는다.
import {
  type CreateBatchInput,
  ERROR_CODES,
  type ErrorCode,
  MESSAGE_LIMITS,
  OUTBOX_EVENT_TYPES,
} from '@notifyhub/contracts';
import { renderTemplate } from '@notifyhub/shared';
import type { Batch, Prisma } from './generated/client.js';

/** 검증 오류를 한 번에 담는 최대 개수. 1000명이 모두 틀려도 결과가 커지지 않게 한다. */
export const MAX_REPORTED_ERRORS = 20;

export interface BatchScope {
  organizationId: string;
  projectId: string;
}

/** 접수할 수 없는 이유. 호출한 쪽이 HTTP 응답이나 실행 기록으로 바꾼다. */
export interface BatchProblem {
  /** 입력 형식이 틀린 경우는 VALIDATION(400), 나머지는 상태가 맞지 않는 것(422)이다. */
  code: ErrorCode | 'VALIDATION';
  message: string;
  details?: unknown;
}

export interface BatchContent {
  templateId?: string;
  subject?: string;
  body: string;
}

type Db = Pick<Prisma.TransactionClient, 'channel' | 'template'>;

/** 받는 사람 목록의 입력 중 접수에 필요한 부분. API 요청과 캠페인이 같은 모양을 쓴다. */
export type BatchRequest = Pick<
  CreateBatchInput,
  'channelId' | 'subject' | 'text' | 'templateId' | 'variables' | 'metadata' | 'recipients'
>;

export type BatchRecipient = NonNullable<CreateBatchInput['recipients']>[number];

/** 받는 사람이 정해진 접수 내용. 저장은 이 모양으로 한다. */
export type BatchSource = Omit<BatchRequest, 'recipients'> & { recipients: BatchRecipient[] };

export type PreparedBatch =
  | {
      ok: true;
      content: BatchContent;
      /** 받는 사람이 없으면(Slack/Discord/Telegram) 주소가 빈 한 명. 사용량도 이 수로 센다. */
      recipients: BatchRecipient[];
    }
  | { ok: false; problem: BatchProblem };

/** 채널로 바로 가는 1건. 단일 메시지가 `to` 없이 보낼 때와 같이 빈 주소로 저장한다. */
const CHANNEL_ONLY: BatchRecipient[] = [{ to: '' }];

/**
 * 채널, 이메일 주소, 템플릿 변수를 받는 사람 전원에 대해 검사하고 저장할 내용을 정한다.
 * 하나라도 안 되면 전체를 거절한다(아무것도 저장하지 않는다).
 * 템플릿은 접수 시점의 원문을 Batch에 남기므로 이후 템플릿을 고쳐도 내용은 바뀌지 않는다.
 * 받는 사람은 이메일에서만 필수이고, Telegram은 비워 두면 채널의 chatId로 1건을 보낸다.
 * Slack/Discord는 `fixedDestination`(캠페인)일 때만 받는다.
 */
export async function prepareBatch(
  db: Db,
  scope: BatchScope,
  request: BatchRequest,
  options: { fixedDestination: boolean } = { fixedDestination: false },
): Promise<PreparedBatch> {
  const channel = await db.channel.findFirst({
    where: {
      id: request.channelId,
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      enabled: true,
      deletedAt: null,
    },
    select: { type: true },
  });

  if (!channel) {
    return {
      ok: false,
      problem: {
        code: ERROR_CODES.CHANNEL_NOT_AVAILABLE,
        message: 'The channel does not exist, is disabled, or belongs to another project',
        details: { channelIds: [request.channelId] },
      },
    };
  }

  // Slack과 Discord는 채널 하나로 1건만 가서 대량 발송이 일반 메시지 발송과 같아진다.
  // 반복 발송(캠페인)만 이 채널로 보낼 수 있고, 대량 발송은 받는 사람이 있는 채널로 제한한다.
  if (!options.fixedDestination && (channel.type === 'SLACK' || channel.type === 'DISCORD')) {
    return {
      ok: false,
      problem: {
        code: 'VALIDATION',
        message: `Batches need a channel with recipients (Email or Telegram). Use POST /v1/messages for ${channel.type === 'SLACK' ? 'Slack' : 'Discord'}`,
        details: [{ path: ['channelId'], message: 'channel type does not support batches' }],
      },
    };
  }

  const given = request.recipients ?? [];

  if (given.length === 0 && channel.type === 'EMAIL') {
    return {
      ok: false,
      problem: {
        code: 'VALIDATION',
        message: 'Email requires at least one recipient',
        details: [{ path: ['recipients'], message: 'is required for email' }],
      },
    };
  }

  const input: BatchSource = { ...request, recipients: given.length > 0 ? given : CHANNEL_ONLY };

  if (channel.type === 'EMAIL') {
    const invalid = input.recipients
      .map((recipient, index) => ({ recipient, index }))
      .filter(({ recipient }) => !recipient.to.includes('@'));

    if (invalid.length > 0) {
      return {
        ok: false,
        problem: {
          code: 'VALIDATION',
          message: 'Email recipients require a valid address in "to"',
          details: invalid
            .slice(0, MAX_REPORTED_ERRORS)
            .map(({ index }) => ({ path: ['recipients', String(index), 'to'] })),
        },
      };
    }
  }

  return resolveContent(db, scope, input);
}

async function resolveContent(
  db: Db,
  scope: BatchScope,
  input: BatchSource,
): Promise<PreparedBatch> {
  if (!input.templateId) {
    return {
      ok: true,
      content: { subject: input.subject, body: input.text as string },
      recipients: input.recipients,
    };
  }

  const template = await db.template.findFirst({
    where: {
      id: input.templateId,
      organizationId: scope.organizationId,
      projectId: scope.projectId,
    },
  });

  if (!template) {
    return {
      ok: false,
      problem: {
        code: ERROR_CODES.TEMPLATE_NOT_AVAILABLE,
        message: 'The template does not exist or belongs to another project',
      },
    };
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
    return {
      ok: false,
      problem: {
        code: ERROR_CODES.TEMPLATE_VARIABLES_MISSING,
        message: `Template variables are missing for ${missing.length} value(s)`,
        details: missing.slice(0, MAX_REPORTED_ERRORS),
      },
    };
  }

  if (invalid.length > 0) {
    return {
      ok: false,
      problem: {
        code: ERROR_CODES.TEMPLATE_RENDER_INVALID,
        message: `The rendered content is invalid for ${invalid.length} recipient(s)`,
        details: invalid.slice(0, MAX_REPORTED_ERRORS),
      },
    };
  }

  return {
    ok: true,
    content: {
      templateId: template.id,
      subject: template.subject ?? undefined,
      body: template.body,
    },
    recipients: input.recipients,
  };
}

/**
 * Batch와 펼치기 이벤트 하나를 저장한다. 사용량 예약과 같은 트랜잭션 안에서 부른다.
 * 예약은 펼치는 시점을 미룬다. 대기가 DB에 있어 Valkey와 무관하다.
 */
export async function insertBatch(
  tx: Prisma.TransactionClient,
  scope: BatchScope,
  input: BatchSource,
  content: BatchContent,
  scheduledAt: Date | undefined,
): Promise<Batch> {
  const batch = await tx.batch.create({
    data: {
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      channelId: input.channelId,
      ...content,
      variables: input.variables as Prisma.InputJsonValue | undefined,
      recipients: input.recipients as Prisma.InputJsonValue,
      metadata: input.metadata as Prisma.InputJsonValue | undefined,
      scheduledAt,
      total: input.recipients.length,
    },
  });

  await tx.outboxEvent.create({
    data: {
      organizationId: scope.organizationId,
      type: OUTBOX_EVENT_TYPES.batchExpand,
      aggregateId: batch.id,
      payload: { batchId: batch.id, organizationId: scope.organizationId },
      availableAt: scheduledAt ?? new Date(),
    },
  });

  return batch;
}
