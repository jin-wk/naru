import {
  type CreateBatchInput,
  createBatchSchema,
  type ListBatchesQuery,
  listBatchesQuerySchema,
} from '@naru/contracts';
import { PrismaService } from '@naru/database';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { MinRole, RolesGuard } from '../auth/roles.guard.js';
import { assertProjectInOrganization } from '../common/project.js';
import { IDEMPOTENCY_API_HEADER, parseIdempotencyKey } from '../message/idempotency-header.js';
import type { MessageScope } from '../message/message.service.js';
import { SECURITY } from '../swagger.js';
import { BatchService } from './batch.service.js';

/** 대시보드용. API Key 대신 Clerk 인증과 프로젝트 소유 확인을 쓴다. */
@ApiTags('Dashboard Batches')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1/projects/:projectId/batches')
@UseGuards(ClerkAuthGuard, RolesGuard)
export class ProjectBatchController {
  constructor(
    private readonly batches: BatchService,
    private readonly prisma: PrismaService,
  ) {}

  @ApiOperation({ summary: '대시보드에서 대량 발송 (비동기, 202)' })
  @ApiHeader(IDEMPOTENCY_API_HEADER)
  @MinRole('MEMBER')
  @Post()
  @HttpCode(202)
  async create(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Body({ schema: createBatchSchema }) body: CreateBatchInput,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.batches.create(
      await this.scope(tenant, projectId),
      body,
      parseIdempotencyKey(idempotencyKey),
    );
  }

  @ApiOperation({ summary: '프로젝트의 대량 발송 목록' })
  @Get()
  async list(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Query({ schema: listBatchesQuerySchema }) query: ListBatchesQuery,
  ) {
    return this.batches.list(await this.scope(tenant, projectId), query);
  }

  @ApiOperation({ summary: '대량 발송 진행 상황' })
  @Get(':batchId')
  async get(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Param('batchId') batchId: string,
  ) {
    return this.batches.get(await this.scope(tenant, projectId), batchId);
  }

  @ApiOperation({ summary: '예약한 대량 발송 취소 (예약 시각 전에만)' })
  @MinRole('MEMBER')
  @Post(':batchId/cancel')
  @HttpCode(200)
  async cancel(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Param('batchId') batchId: string,
  ) {
    return this.batches.cancel(await this.scope(tenant, projectId), batchId);
  }

  private async scope(tenant: TenantContext, projectId: string): Promise<MessageScope> {
    await assertProjectInOrganization(this.prisma, tenant.organizationId, projectId);

    return { organizationId: tenant.organizationId, projectId };
  }
}
