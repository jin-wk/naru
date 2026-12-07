import { Injectable } from '@nestjs/common';
import {
  type CreateCampaignInput,
  createCampaignSchema,
  type ErrorCode,
  type ListBatchesQuery,
  type UpdateCampaignInput,
} from '@notifyhub/contracts';
import {
  type BatchProblem,
  type Campaign,
  type CampaignRun,
  type Prisma,
  PrismaService,
  prepareBatch,
} from '@notifyhub/database';
import { nextOccurrence, type Schedule, scheduleProblem } from '@notifyhub/shared';
import { AppException } from '../common/app-exception.js';
import { type MessageScope, unprocessable } from '../message/message.service.js';

type Recipient = { to: string; variables?: Record<string, string> };

/** 주소가 있는 받는 사람만. 주소가 빈 항목은 "받는 사람 없이 채널로 1건"을 저장하는 자리표시자다. */
const addressed = (recipients: unknown): Recipient[] =>
  (recipients as Recipient[]).filter((recipient) => recipient.to !== '');

/** 접수할 수 없는 이유를 대량 발송과 같은 응답 모양(400 형식 오류, 422 상태 오류)으로 바꾼다. */
function toException({ code, message, details }: BatchProblem): AppException {
  return code === 'VALIDATION'
    ? AppException.validation(message, details)
    : unprocessable(code as ErrorCode, message, details);
}

function scheduleOf(input: CreateCampaignInput | Campaign): Schedule {
  return {
    frequency: input.frequency,
    time: input.time,
    timezone: input.timezone,
    weekdays: input.weekdays ?? undefined,
    dayOfMonth: input.dayOfMonth ?? undefined,
  };
}

/** 저장할 필드. 사용하지 않는 일정 값은 비워서 이전 주기의 값이 남지 않게 한다. */
function toData(
  input: CreateCampaignInput,
  recipients: Recipient[],
): Omit<Prisma.CampaignUncheckedCreateInput, 'organizationId' | 'projectId'> {
  return {
    name: input.name,
    channelId: input.channelId,
    templateId: input.templateId ?? null,
    subject: input.subject ?? null,
    text: input.text ?? null,
    variables: (input.variables ?? undefined) as Prisma.InputJsonValue | undefined,
    // 접수 검사가 정한 받는 사람. 없으면 채널로 가는 1건(빈 주소)이라 실행할 때도 같은 규칙으로 처리된다.
    recipients: recipients as Prisma.InputJsonValue,
    metadata: (input.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
    frequency: input.frequency,
    time: input.time,
    timezone: input.timezone,
    weekdays: input.frequency === 'WEEKLY' ? [...new Set(input.weekdays ?? [])].sort() : [],
    dayOfMonth: input.frequency === 'MONTHLY' ? (input.dayOfMonth ?? null) : null,
    enabled: input.enabled,
  };
}

@Injectable()
export class CampaignService {
  constructor(private readonly prisma: PrismaService) {}

  async create(scope: MessageScope, input: CreateCampaignInput) {
    const recipients = await this.validate(scope, input);

    const campaign = await this.prisma.campaign.create({
      data: {
        ...toData(input, recipients),
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        nextRunAt: input.enabled ? nextOccurrence(scheduleOf(input), new Date()) : null,
      },
    });

    return toView(campaign, true);
  }

  async list(scope: MessageScope, query: ListBatchesQuery) {
    const cursor = query.cursor
      ? await this.prisma.campaign.findFirst({
          where: { ...scope, id: query.cursor },
          select: { id: true, createdAt: true },
        })
      : null;

    if (query.cursor && !cursor) {
      return { data: [], nextCursor: null };
    }

    const rows = await this.prisma.campaign.findMany({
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
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;

    return {
      data: page.map((campaign) => toView(campaign, false)),
      nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async get(scope: MessageScope, campaignId: string) {
    return toView(await this.find(scope, campaignId), true);
  }

  /**
   * 보낸 필드만 바꾸고, 합친 결과를 다시 검증한다. 다음 실행 시각은 지금 기준으로 다시 계산한다
   * (이미 만들어진 Batch는 만들 때의 내용을 그대로 쓴다).
   */
  async update(scope: MessageScope, campaignId: string, patch: UpdateCampaignInput) {
    const current = await this.find(scope, campaignId);
    const { recipients: patchRecipients, ...fields } = patch;
    // 받는 사람을 보냈으면 통째로 바꾼다(빈 목록이면 모두 지운다). 안 보냈으면 저장된 것을 그대로 둔다.
    // 주소가 빈 자리표시자(받는 사람 없음)는 입력이 아니므로 빼서 다시 검증한다.
    const kept = patchRecipients ?? addressed(current.recipients);
    const merged = createCampaignSchema.safeParse({
      name: current.name,
      channelId: current.channelId,
      templateId: current.templateId ?? undefined,
      subject: current.subject ?? undefined,
      text: current.text ?? undefined,
      variables: current.variables ?? undefined,
      recipients: kept.length > 0 ? kept : undefined,
      metadata: current.metadata ?? undefined,
      frequency: current.frequency,
      time: current.time,
      timezone: current.timezone,
      weekdays: current.weekdays,
      dayOfMonth: current.dayOfMonth ?? undefined,
      enabled: current.enabled,
      // 본문과 템플릿은 둘 중 하나만 두고 제목과 변수는 그 내용에 딸려 있다. 하나라도 보내면 내용을 통째로 바꾼다.
      ...(patch.text !== undefined || patch.templateId !== undefined
        ? { text: undefined, templateId: undefined, subject: undefined, variables: undefined }
        : {}),
      ...fields,
    });

    if (!merged.success) {
      throw AppException.validation(
        'Invalid campaign',
        merged.error.issues.map((issue) => ({
          path: issue.path.map(String),
          message: issue.message,
        })),
      );
    }

    const recipients = await this.validate(scope, merged.data);

    const updated = await this.prisma.campaign.update({
      where: { id: campaignId },
      data: {
        ...toData(merged.data, recipients),
        nextRunAt: merged.data.enabled ? nextOccurrence(scheduleOf(merged.data), new Date()) : null,
      },
    });

    return toView(updated, true);
  }

  async remove(scope: MessageScope, campaignId: string): Promise<void> {
    await this.find(scope, campaignId);
    await this.prisma.campaign.delete({ where: { id: campaignId } });
  }

  async listRuns(scope: MessageScope, campaignId: string, query: ListBatchesQuery) {
    await this.find(scope, campaignId);

    const cursor = query.cursor
      ? await this.prisma.campaignRun.findFirst({
          where: { campaignId, id: query.cursor },
          select: { id: true, occurrenceAt: true },
        })
      : null;

    if (query.cursor && !cursor) {
      return { data: [], nextCursor: null };
    }

    const rows = await this.prisma.campaignRun.findMany({
      where: cursor ? { campaignId, occurrenceAt: { lt: cursor.occurrenceAt } } : { campaignId },
      orderBy: { occurrenceAt: 'desc' },
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;

    return {
      data: page.map(runView),
      nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
    };
  }

  private async find(scope: MessageScope, campaignId: string): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, organizationId: scope.organizationId, projectId: scope.projectId },
    });

    if (!campaign) {
      throw AppException.notFound('Campaign not found');
    }

    return campaign;
  }

  /** 일정과, 지금 시점의 채널·템플릿·받는 사람을 검사한다. 실행할 때 다시 검사하므로 이후 바뀌면 그 실행만 실패한다. */
  private async validate(scope: MessageScope, input: CreateCampaignInput): Promise<Recipient[]> {
    const problem = scheduleProblem(scheduleOf(input));

    if (problem) {
      throw AppException.validation(problem, [{ path: ['time'], message: problem }]);
    }

    const prepared = await prepareBatch(this.prisma, scope, input, { fixedDestination: true });

    if (!prepared.ok) {
      throw toException(prepared.problem);
    }

    return prepared.recipients;
  }
}

function toView(campaign: Campaign, withRecipients: boolean) {
  // 받는 사람 없이 채널로 가는 캠페인은 주소가 빈 한 건으로 저장돼 있다. 화면에는 받는 사람 0명으로 보인다.
  const recipients = addressed(campaign.recipients);

  return {
    id: campaign.id,
    name: campaign.name,
    channelId: campaign.channelId,
    templateId: campaign.templateId,
    subject: campaign.subject,
    text: campaign.text,
    variables: campaign.variables,
    metadata: campaign.metadata,
    frequency: campaign.frequency,
    time: campaign.time,
    timezone: campaign.timezone,
    weekdays: campaign.weekdays,
    dayOfMonth: campaign.dayOfMonth,
    enabled: campaign.enabled,
    nextRunAt: campaign.nextRunAt,
    recipientCount: recipients.length,
    ...(withRecipients ? { recipients } : {}),
    createdAt: campaign.createdAt,
    updatedAt: campaign.updatedAt,
  };
}

function runView(run: CampaignRun) {
  return {
    id: run.id,
    occurrenceAt: run.occurrenceAt,
    status: run.status,
    reason: run.reason,
    detail: run.detail,
    batchId: run.batchId,
    createdAt: run.createdAt,
  };
}
