import { type UsageQuery, usageQuerySchema } from '@naru/contracts';
import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { SECURITY } from '../swagger.js';
import { UsageService } from '../usage/usage.service.js';
import { AnalyticsService } from './analytics.service.js';

@ApiTags('Analytics')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1/analytics')
@UseGuards(ClerkAuthGuard, RolesGuard)
export class AnalyticsController {
  constructor(
    private readonly analytics: AnalyticsService,
    private readonly quota: UsageService,
  ) {}

  @ApiOperation({ summary: '프로젝트의 발송 통계 (24h, 7d, 30d)' })
  @Get('usage')
  usage(
    @CurrentTenant() tenant: TenantContext,
    @Query({ schema: usageQuerySchema }) query: UsageQuery,
  ) {
    return this.analytics.usage(tenant.organizationId, query);
  }

  @ApiOperation({ summary: '조직의 이번 달 발송 사용량과 상한 (UTC 기준 달)' })
  @Get('quota')
  current(@CurrentTenant() tenant: TenantContext) {
    return this.quota.current(tenant.organizationId);
  }
}
