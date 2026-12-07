import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ERROR_CODES } from '@notifyhub/contracts';
import {
  monthlyLimitOf,
  nextPeriodStart,
  type Prisma,
  PrismaService,
  periodOf,
  releaseUsage,
  reserveUsage,
  UsageLimitExceededError,
} from '@notifyhub/database';
import { AppException } from '../common/app-exception.js';
import type { ApiEnv } from '../config/env.js';

/**
 * 조직의 월 발송 상한. 규칙은 `@notifyhub/database`에 있고(Worker의 캠페인도 같은 것을 쓴다),
 * 여기서는 기본값을 설정에서 읽고 오류를 HTTP 응답으로 바꾼다.
 * 접수하는 Delivery 수로 센다(재시도는 같은 Delivery라 세지 않는다). 예약은 접수한 달에 센다.
 */
@Injectable()
export class UsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<ApiEnv, true>,
  ) {}

  async reserve(tx: Prisma.TransactionClient, organizationId: string, count: number) {
    try {
      await reserveUsage(tx, organizationId, count, this.defaultLimit());
    } catch (error) {
      if (error instanceof UsageLimitExceededError) {
        throw new AppException(
          ERROR_CODES.USAGE_LIMIT_EXCEEDED,
          error.message,
          HttpStatus.FORBIDDEN,
          {
            limit: error.limit,
            used: error.used,
            requested: error.requested,
            resetsAt: error.resetsAt,
          },
        );
      }

      throw error;
    }
  }

  release(tx: Prisma.TransactionClient, organizationId: string, count: number, at: Date) {
    return releaseUsage(tx, organizationId, count, at);
  }

  async current(organizationId: string) {
    const now = new Date();
    const counter = await this.prisma.usageCounter.findUnique({
      where: { organizationId_period: { organizationId, period: periodOf(now) } },
    });

    return {
      period: periodOf(now),
      used: counter?.deliveryCount ?? 0,
      limit: await monthlyLimitOf(this.prisma, organizationId, this.defaultLimit()),
      resetsAt: nextPeriodStart(now),
    };
  }

  private defaultLimit(): number {
    return this.config.get('MONTHLY_DELIVERY_LIMIT', { infer: true });
  }
}
