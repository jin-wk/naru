import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ERROR_CODES } from '@notifyhub/contracts';
import { type Prisma, PrismaService } from '@notifyhub/database';
import { AppException } from '../common/app-exception.js';
import type { ApiEnv } from '../config/env.js';

/** UTC 기준 달. 조직 시간대와 무관하게 모두에게 같은 날 초기화된다. */
export function periodOf(date: Date): string {
  return date.toISOString().slice(0, 7);
}

function nextPeriodStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

/**
 * 조직의 월 발송 상한. 접수하는 Delivery 수로 센다(재시도는 같은 Delivery라 세지 않는다).
 * 예약은 접수한 달에 센다. 취소하면 돌려준다.
 */
@Injectable()
export class UsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<ApiEnv, true>,
  ) {}

  /**
   * 발송 접수와 같은 트랜잭션 안에서 부른다. 검사와 증가가 한 UPDATE라 동시 요청이 상한을 넘기지 못하고,
   * 이 뒤에서 실패하면 롤백되어 센 수도 함께 사라진다. 같은 조직의 접수는 이 행에서 짧게 순서대로 처리된다.
   */
  async reserve(tx: Prisma.TransactionClient, organizationId: string, count: number) {
    const now = new Date();
    const period = periodOf(now);
    const limit = await this.limitOf(tx, organizationId);

    await tx.usageCounter.upsert({
      where: { organizationId_period: { organizationId, period } },
      create: { organizationId, period },
      update: {},
    });

    const { count: updated } = await tx.usageCounter.updateMany({
      where: { organizationId, period, deliveryCount: { lte: limit - count } },
      data: { deliveryCount: { increment: count } },
    });

    if (updated === 1) {
      return;
    }

    const { deliveryCount } = await tx.usageCounter.findUniqueOrThrow({
      where: { organizationId_period: { organizationId, period } },
    });

    throw new AppException(
      ERROR_CODES.USAGE_LIMIT_EXCEEDED,
      `The monthly delivery limit (${limit}) would be exceeded`,
      HttpStatus.FORBIDDEN,
      { limit, used: deliveryCount, requested: count, resetsAt: nextPeriodStart(now) },
    );
  }

  /** 접수한 뒤 보내지 않기로 한(취소한) 수를 접수한 달에서 뺀다. */
  async release(tx: Prisma.TransactionClient, organizationId: string, count: number, at: Date) {
    await tx.usageCounter.updateMany({
      where: { organizationId, period: periodOf(at), deliveryCount: { gte: count } },
      data: { deliveryCount: { decrement: count } },
    });
  }

  async current(organizationId: string) {
    const now = new Date();
    const counter = await this.prisma.usageCounter.findUnique({
      where: { organizationId_period: { organizationId, period: periodOf(now) } },
    });

    return {
      period: periodOf(now),
      used: counter?.deliveryCount ?? 0,
      limit: await this.limitOf(this.prisma, organizationId),
      resetsAt: nextPeriodStart(now),
    };
  }

  private async limitOf(
    db: Pick<Prisma.TransactionClient, 'organization'>,
    organizationId: string,
  ): Promise<number> {
    const organization = await db.organization.findUnique({
      where: { id: organizationId },
      select: { monthlyDeliveryLimit: true },
    });

    return (
      organization?.monthlyDeliveryLimit ??
      this.config.get('MONTHLY_DELIVERY_LIMIT', { infer: true })
    );
  }
}
