import {
  type CreateCampaignInput,
  createCampaignSchema,
  type ListBatchesQuery,
  listCampaignRunsQuerySchema,
  listCampaignsQuerySchema,
  type UpdateCampaignInput,
  updateCampaignSchema,
} from '@naru/contracts';
import { PrismaService } from '@naru/database';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { MinRole, RolesGuard } from '../auth/roles.guard.js';
import { assertProjectInOrganization } from '../common/project.js';
import type { MessageScope } from '../message/message.service.js';
import { SECURITY } from '../swagger.js';
import { CampaignService } from './campaign.service.js';

/** 대시보드용. API Key 대신 Clerk 인증과 프로젝트 소유 확인을 쓴다. */
@ApiTags('Dashboard Campaigns')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1/projects/:projectId/campaigns')
@UseGuards(ClerkAuthGuard, RolesGuard)
export class ProjectCampaignController {
  constructor(
    private readonly campaigns: CampaignService,
    private readonly prisma: PrismaService,
  ) {}

  @ApiOperation({ summary: '반복 발송(캠페인) 만들기' })
  @MinRole('MEMBER')
  @Post()
  async create(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Body({ schema: createCampaignSchema }) body: CreateCampaignInput,
  ) {
    return this.campaigns.create(await this.scope(tenant, projectId), body);
  }

  @ApiOperation({ summary: '프로젝트의 캠페인 목록' })
  @Get()
  async list(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Query({ schema: listCampaignsQuerySchema }) query: ListBatchesQuery,
  ) {
    return this.campaigns.list(await this.scope(tenant, projectId), query);
  }

  @ApiOperation({ summary: '캠페인 상세 (받는 사람 포함)' })
  @Get(':campaignId')
  async get(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Param('campaignId') campaignId: string,
  ) {
    return this.campaigns.get(await this.scope(tenant, projectId), campaignId);
  }

  @ApiOperation({ summary: '캠페인 수정/중지/재개. 다음 실행부터 반영된다' })
  @MinRole('MEMBER')
  @Patch(':campaignId')
  async update(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Param('campaignId') campaignId: string,
    @Body({ schema: updateCampaignSchema }) body: UpdateCampaignInput,
  ) {
    return this.campaigns.update(await this.scope(tenant, projectId), campaignId, body);
  }

  @ApiOperation({ summary: '캠페인 삭제 (실행 기록도 함께 지운다)' })
  @MinRole('MEMBER')
  @Delete(':campaignId')
  @HttpCode(204)
  async remove(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Param('campaignId') campaignId: string,
  ) {
    await this.campaigns.remove(await this.scope(tenant, projectId), campaignId);
  }

  @ApiOperation({ summary: '캠페인 실행 기록 (최근 순)' })
  @Get(':campaignId/runs')
  async runs(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Param('campaignId') campaignId: string,
    @Query({ schema: listCampaignRunsQuerySchema }) query: ListBatchesQuery,
  ) {
    return this.campaigns.listRuns(await this.scope(tenant, projectId), campaignId, query);
  }

  private async scope(tenant: TenantContext, projectId: string): Promise<MessageScope> {
    await assertProjectInOrganization(this.prisma, tenant.organizationId, projectId);

    return { organizationId: tenant.organizationId, projectId };
  }
}
