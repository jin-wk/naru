import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type BatchSource,
  type Campaign,
  type CampaignRunStatus,
  insertBatch,
  type Prisma,
  PrismaService,
  prepareBatch,
  publishCampaignFailureWebhooks,
  reserveUsage,
  UsageLimitExceededError,
} from '@notifyhub/database';
import { nextOccurrence, occurrencesBetween, type Schedule } from '@notifyhub/shared';
import type { WorkerEnv } from '../config/env.js';

const DUE_PER_PAGE = 20;
const TRANSACTION_TIMEOUT_MS = 30_000;

interface RunRecord {
  occurrenceAt: Date;
  status: CampaignRunStatus;
  reason?: string;
  detail?: Prisma.InputJsonValue;
  batchId?: string;
}

/**
 * 반복 발송(캠페인) 스케줄러. 예정 시각이 지난 캠페인을 잡아 실행마다 Batch를 하나 만든다.
 * 캠페인 한 건의 처리(실행 기록, 사용량 예약, Batch 생성, 다음 시각 갱신)는 한 트랜잭션이라
 * 도중에 죽어도 반쯤 된 것이 남지 않는다. 같은 예정 시각의 실행은 (campaignId, occurrenceAt) 유일 키로 한 번만 만든다.
 *
 * - 유예 시간(CAMPAIGN_GRACE_MS)이 지나도록 시작하지 못한 예정 시각은 MISSED로 기록하고 보내지 않는다.
 * - 월 상한이 모자라면 그 실행만 SKIPPED로 기록한다. 나중에 다시 보내지 않고 다음 예정 시각에 정상 동작한다.
 * - 채널이 꺼졌거나 템플릿이 맞지 않으면 그 실행만 FAILED로 기록한다. 어느 경우든 스케줄은 이어진다.
 */
@Injectable()
export class CampaignScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('CampaignScheduler');
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  onApplicationBootstrap(): void {
    this.schedule();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);

    await this.running;
  }

  private schedule(): void {
    if (this.stopped) {
      return;
    }

    this.timer = setTimeout(
      () => {
        this.running = this.tick().finally(() => this.schedule());
      },
      this.config.get('CAMPAIGN_POLL_INTERVAL_MS', { infer: true }),
    );
  }

  private async tick(): Promise<void> {
    // 이번 틱에 오류가 난 캠페인. 롤백되어 계속 due라서 빼지 않으면 같은 것만 반복해 다음으로 넘어가지 못한다.
    const failed: string[] = [];

    try {
      let page: number;

      // 같은 시각에 몰린 캠페인을 한 틱에 모두 처리한다. 폴링 간격마다 20개씩만 하면
      // Worker가 멀쩡히 떠 있어도 뒤쪽 캠페인이 유예 시간을 넘겨 MISSED로 기록된다.
      do {
        const due = await this.prisma.$queryRaw<{ id: string }[]>`
          SELECT id FROM campaign
          WHERE enabled
            AND next_run_at <= ${new Date().toISOString()}::timestamptz AT TIME ZONE 'UTC'
            AND id <> ALL(${failed}::text[])
          ORDER BY next_run_at
          LIMIT ${DUE_PER_PAGE}`;

        for (const { id } of due) {
          if (this.stopped) {
            return;
          }

          // 한 캠페인의 오류가 다른 캠페인을 막지 않게 한다. 롤백되어 다음 틱에 다시 시도한다.
          await this.runOne(id).catch((error) => {
            failed.push(id);
            this.logger.error(
              `Campaign ${id} failed`,
              error instanceof Error ? error.stack : String(error),
            );
          });
        }

        page = due.length;
      } while (page === DUE_PER_PAGE && !this.stopped);
    } catch (error) {
      this.logger.error(
        'Campaign tick failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private runOne(id: string): Promise<void> {
    return this.prisma.$transaction(
      async (tx) => {
        // 다른 Worker가 이미 잡았거나 그사이 수정/중지되었으면 건너뛴다.
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM campaign
          WHERE id = ${id}
            AND enabled
            AND next_run_at <= ${new Date().toISOString()}::timestamptz AT TIME ZONE 'UTC'
          FOR UPDATE SKIP LOCKED`;

        if (locked.length === 0) {
          return;
        }

        const campaign = await tx.campaign.findUniqueOrThrow({ where: { id } });

        await this.process(tx, campaign);
      },
      { timeout: TRANSACTION_TIMEOUT_MS },
    );
  }

  private async process(tx: Prisma.TransactionClient, campaign: Campaign): Promise<void> {
    const now = new Date();
    const grace = this.config.get('CAMPAIGN_GRACE_MS', { infer: true });
    const first = campaign.nextRunAt as Date;
    const schedule = toSchedule(campaign);

    // 놓친 예정 시각까지 모두 기록하려고 첫 예정 시각부터 지금까지를 훑는다. 하루에 한 번 이하라 개수가 제한된다.
    const occurrences = occurrencesBetween(schedule, new Date(first.getTime() - 1), now);
    const records: RunRecord[] = [];

    for (const occurrenceAt of occurrences) {
      if (now.getTime() - occurrenceAt.getTime() > grace) {
        records.push({ occurrenceAt, status: 'FAILED', reason: 'MISSED' });

        continue;
      }

      records.push(await this.execute(tx, campaign, occurrenceAt));
    }

    for (const record of records) {
      const exists = await tx.campaignRun.findUnique({
        where: {
          campaignId_occurrenceAt: { campaignId: campaign.id, occurrenceAt: record.occurrenceAt },
        },
        select: { id: true },
      });

      if (exists) {
        continue;
      }

      const run = await tx.campaignRun.create({
        data: { organizationId: campaign.organizationId, campaignId: campaign.id, ...record },
      });

      if (run.status !== 'CREATED') {
        await publishCampaignFailureWebhooks(tx, campaign, run);
      }
    }

    await tx.campaign.update({
      where: { id: campaign.id },
      data: { nextRunAt: nextOccurrence(schedule, now) },
    });
  }

  /** 한 예정 시각의 실행. 이미 기록된 예정 시각이면 아무것도 만들지 않는다(기록만 건너뛴다). */
  private async execute(
    tx: Prisma.TransactionClient,
    campaign: Campaign,
    occurrenceAt: Date,
  ): Promise<RunRecord> {
    const already = await tx.campaignRun.findUnique({
      where: { campaignId_occurrenceAt: { campaignId: campaign.id, occurrenceAt } },
      select: { status: true },
    });

    if (already) {
      return { occurrenceAt, status: already.status };
    }

    const scope = { organizationId: campaign.organizationId, projectId: campaign.projectId };
    const source = {
      channelId: campaign.channelId,
      templateId: campaign.templateId ?? undefined,
      subject: campaign.subject ?? undefined,
      text: campaign.text ?? undefined,
      variables: campaign.variables ?? undefined,
      metadata: campaign.metadata ?? undefined,
      recipients: campaign.recipients,
    } as BatchSource;

    const prepared = await prepareBatch(tx, scope, source, { fixedDestination: true });

    if (!prepared.ok) {
      return {
        occurrenceAt,
        status: 'FAILED',
        reason: prepared.problem.code,
        detail: { message: prepared.problem.message } as Prisma.InputJsonValue,
      };
    }

    try {
      await reserveUsage(
        tx,
        campaign.organizationId,
        source.recipients.length,
        this.config.get('MONTHLY_DELIVERY_LIMIT', { infer: true }),
      );
    } catch (error) {
      if (error instanceof UsageLimitExceededError) {
        return {
          occurrenceAt,
          status: 'SKIPPED',
          reason: 'USAGE_LIMIT_EXCEEDED',
          detail: {
            limit: error.limit,
            used: error.used,
            requested: error.requested,
            resetsAt: error.resetsAt.toISOString(),
          },
        };
      }

      throw error;
    }

    const batch = await insertBatch(tx, scope, source, prepared.content, undefined);

    return { occurrenceAt, status: 'CREATED', batchId: batch.id };
  }
}

export function toSchedule(campaign: Campaign): Schedule {
  return {
    frequency: campaign.frequency,
    time: campaign.time,
    timezone: campaign.timezone,
    weekdays: campaign.weekdays,
    dayOfMonth: campaign.dayOfMonth ?? undefined,
  };
}
