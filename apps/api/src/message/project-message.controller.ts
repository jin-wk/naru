import {
  type CreateMessageInput,
  createMessageSchema,
  type ListMessagesQuery,
  listMessagesQuerySchema,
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
import { SECURITY } from '../swagger.js';
import { IDEMPOTENCY_API_HEADER, parseIdempotencyKey } from './idempotency-header.js';
import { type MessageScope, MessageService } from './message.service.js';

/** 대시보드용. 브라우저에 API Key를 두지 않도록 Clerk 인증과 프로젝트 소유 확인을 쓴다. */
@ApiTags('Dashboard Messages')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1/projects/:projectId/messages')
@UseGuards(ClerkAuthGuard, RolesGuard)
export class ProjectMessageController {
  constructor(
    private readonly messages: MessageService,
    private readonly prisma: PrismaService,
  ) {}

  @ApiOperation({ summary: '대시보드에서 메시지 발송 (비동기, 202)' })
  @ApiHeader(IDEMPOTENCY_API_HEADER)
  @MinRole('MEMBER')
  @Post()
  @HttpCode(202)
  async create(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Body({ schema: createMessageSchema }) body: CreateMessageInput,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const scope = await this.scope(tenant, projectId);

    return this.messages.create(scope, body, parseIdempotencyKey(idempotencyKey));
  }

  @ApiOperation({ summary: '프로젝트의 메시지 목록' })
  @Get()
  async list(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Query({ schema: listMessagesQuerySchema }) query: ListMessagesQuery,
  ) {
    return this.messages.list(await this.scope(tenant, projectId), query);
  }

  @ApiOperation({ summary: '메시지 상세 (Delivery와 시도 이력 포함)' })
  @Get(':messageId')
  async get(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Param('messageId') messageId: string,
  ) {
    return this.messages.get(await this.scope(tenant, projectId), messageId);
  }

  @ApiOperation({ summary: '최종 실패한 Delivery 수동 재시도' })
  @MinRole('MEMBER')
  @Post(':messageId/retry')
  @HttpCode(202)
  async retry(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Param('messageId') messageId: string,
  ) {
    return this.messages.retry(await this.scope(tenant, projectId), messageId);
  }

  @ApiOperation({ summary: '예약 발송 취소 (예약 시각 전에만)' })
  @MinRole('MEMBER')
  @Post(':messageId/cancel')
  @HttpCode(200)
  async cancel(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Param('messageId') messageId: string,
  ) {
    return this.messages.cancel(await this.scope(tenant, projectId), messageId);
  }

  private async scope(tenant: TenantContext, projectId: string): Promise<MessageScope> {
    await assertProjectInOrganization(this.prisma, tenant.organizationId, projectId);

    return { organizationId: tenant.organizationId, projectId };
  }
}
