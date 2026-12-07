import { z } from 'zod';

const name = z.string().trim().min(1).max(100);

export const createProjectSchema = z.object({ name });
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const createApiKeySchema = z.object({
  name,
  expiresAt: z.iso.datetime().optional(),
});
export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;

const channelBase = {
  projectId: z.string().min(1),
  name,
};

const emailChannel = z.object({
  ...channelBase,
  type: z.literal('EMAIL'),
  credentials: z.object({ apiKey: z.string().min(1) }).strict(),
  config: z.object({ from: z.string().min(3).max(320) }).strict(),
});

const slackChannel = z
  .object({
    ...channelBase,
    type: z.literal('SLACK'),
    credentials: z.union([
      z.object({ webhookUrl: z.url() }).strict(),
      z.object({ botToken: z.string().min(1) }).strict(),
    ]),
    config: z
      .object({ channel: z.string().min(1).optional() })
      .strict()
      .default({}),
  })
  .refine((value) => 'webhookUrl' in value.credentials || Boolean(value.config.channel), {
    message: 'config.channel is required when using a bot token',
    path: ['config', 'channel'],
  });

const discordChannel = z
  .object({
    ...channelBase,
    type: z.literal('DISCORD'),
    credentials: z.union([
      z.object({ webhookUrl: z.url() }).strict(),
      z.object({ botToken: z.string().min(1) }).strict(),
    ]),
    config: z
      .object({ channelId: z.string().min(1).optional() })
      .strict()
      .default({}),
  })
  .refine((value) => 'webhookUrl' in value.credentials || Boolean(value.config.channelId), {
    message: 'config.channelId is required when using a bot token',
    path: ['config', 'channelId'],
  });

const telegramChannel = z.object({
  ...channelBase,
  type: z.literal('TELEGRAM'),
  credentials: z.object({ botToken: z.string().min(1) }).strict(),
  config: z
    .object({ chatId: z.string().min(1).optional() })
    .strict()
    .default({}),
});

export const createChannelSchema = z.union([
  emailChannel,
  slackChannel,
  discordChannel,
  telegramChannel,
]);
export type CreateChannelInput = z.infer<typeof createChannelSchema>;

export const listChannelsQuerySchema = z.object({ projectId: z.string().min(1) });

/**
 * 채널 수정. 타입과 프로젝트는 바꿀 수 없다. credentials와 config는 보낸 것으로 통째로 교체하며,
 * 타입별 형식은 API가 생성 스키마로 다시 검사한다.
 */
export const updateChannelSchema = z
  .object({
    name: name.optional(),
    enabled: z.boolean().optional(),
    maxAttempts: z.number().int().min(1).max(10).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
    credentials: z.record(z.string(), z.string()).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update' });
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;

/** 치환이 끝난 내용에도 같은 제한을 적용한다. */
export const MESSAGE_LIMITS = { subject: 200, text: 10_000 } as const;

export const MAX_VARIABLES = 50;

/** 예약은 이 기간 안으로만 받는다. 오래 쌓인 예약은 내용과 채널이 낡기 쉽다. */
export const MAX_SCHEDULE_DAYS = 30;

/** 내용은 text를 직접 주거나 templateId + variables로 만든다. */
export const createMessageSchema = z
  .object({
    subject: z.string().max(MESSAGE_LIMITS.subject).optional(),
    text: z.string().min(1).max(MESSAGE_LIMITS.text).optional(),
    templateId: z.string().min(1).optional(),
    variables: z
      .record(z.string(), z.string().max(2000))
      .refine((value) => Object.keys(value).length <= MAX_VARIABLES, {
        message: `At most ${MAX_VARIABLES} variables`,
      })
      .optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    /** 이 시각에 보낸다. 미래여야 하며 범위는 API에서 현재 시각과 비교해 검사한다. */
    scheduledAt: z.iso.datetime({ offset: true }).optional(),
    targets: z
      .array(
        z.object({
          channelId: z.string().min(1),
          to: z.string().trim().min(1).max(320).optional(),
        }),
      )
      .min(1)
      .max(50),
  })
  .refine((value) => (value.text === undefined) !== (value.templateId === undefined), {
    message: 'Provide exactly one of text or templateId',
    path: ['text'],
  })
  .refine((value) => value.templateId === undefined || value.subject === undefined, {
    message: 'The subject comes from the template',
    path: ['subject'],
  })
  .refine((value) => value.templateId !== undefined || value.variables === undefined, {
    message: 'variables require templateId',
    path: ['variables'],
  });
export type CreateMessageInput = z.infer<typeof createMessageSchema>;

/** 한 번에 받는 사람 수. 요청 본문(2MB)과 한 트랜잭션에서 만들 양을 함께 고려한 값이다. */
export const MAX_BATCH_RECIPIENTS = 1000;

const recipientVariables = z
  .record(z.string(), z.string().max(1000))
  .refine((value) => Object.keys(value).length <= 20, { message: 'At most 20 variables' });

/** 같은 내용을 한 채널의 여러 사람에게 보낸다. 사람마다 variables로 내용을 다르게 채울 수 있다. */
export const createBatchSchema = z
  .object({
    channelId: z.string().min(1),
    subject: z.string().max(MESSAGE_LIMITS.subject).optional(),
    text: z.string().min(1).max(MESSAGE_LIMITS.text).optional(),
    templateId: z.string().min(1).optional(),
    /** 모든 받는 사람에게 적용하는 기본 변수. 사람별 variables가 우선한다. */
    variables: recipientVariables.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    scheduledAt: z.iso.datetime({ offset: true }).optional(),
    recipients: z
      .array(
        z.object({
          to: z.string().trim().min(1).max(320),
          variables: recipientVariables.optional(),
        }),
      )
      .min(1)
      .max(MAX_BATCH_RECIPIENTS),
  })
  .refine((value) => (value.text === undefined) !== (value.templateId === undefined), {
    message: 'Provide exactly one of text or templateId',
    path: ['text'],
  })
  .refine((value) => value.templateId === undefined || value.subject === undefined, {
    message: 'The subject comes from the template',
    path: ['subject'],
  })
  .refine(
    (value) =>
      value.templateId !== undefined ||
      (value.variables === undefined && value.recipients.every((r) => r.variables === undefined)),
    { message: 'variables require templateId', path: ['variables'] },
  );
export type CreateBatchInput = z.infer<typeof createBatchSchema>;

export const listBatchesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).optional(),
});
export type ListBatchesQuery = z.infer<typeof listBatchesQuerySchema>;

/** Idempotency-Key 헤더: 출력 가능한 ASCII 1~255자 */
export const idempotencyKeySchema = z
  .string()
  .regex(/^[\x20-\x7e]{1,255}$/, 'must be 1-255 printable ASCII characters');

export const listMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).optional(),
  state: z.enum(['succeeded', 'failed', 'in_progress', 'scheduled']).optional(),
  channelId: z.string().min(1).optional(),
  /** 메시지 ID, 제목, 본문, 받는 사람에서 찾는다 */
  q: z.string().trim().min(1).max(200).optional(),
  /** 이 Batch의 메시지만 */
  batchId: z.string().min(1).optional(),
  /** 대량 발송으로 만들어진 메시지를 뺀다. 목록이 Batch 하나로 덮이지 않게 대시보드가 쓴다. */
  excludeBatch: z.stringbool().optional(),
});
export type ListMessagesQuery = z.infer<typeof listMessagesQuerySchema>;
