import {
  type CreateWebhookInput,
  createWebhookSchema,
  type ListWebhookEventsQuery,
  listWebhookEventsQuerySchema,
  listWebhooksQuerySchema,
  type UpdateWebhookInput,
  updateWebhookSchema,
} from '@naru/contracts';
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
import { RolesGuard } from '../auth/roles.guard.js';
import { SECURITY } from '../swagger.js';
import { WebhookService } from './webhook.service.js';

@ApiTags('Webhooks')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1/webhooks')
@UseGuards(ClerkAuthGuard, RolesGuard)
export class WebhookController {
  constructor(private readonly webhooks: WebhookService) {}

  @ApiOperation({ summary: 'Webhook 등록 (서명 secret은 이 응답에서만 반환)' })
  @Post()
  @HttpCode(201)
  create(
    @CurrentTenant() tenant: TenantContext,
    @Body({ schema: createWebhookSchema }) body: CreateWebhookInput,
  ) {
    return this.webhooks.create(tenant.organizationId, body);
  }

  @ApiOperation({ summary: '프로젝트의 Webhook 목록' })
  @Get()
  list(
    @CurrentTenant() tenant: TenantContext,
    @Query({ schema: listWebhooksQuerySchema }) query: { projectId: string },
  ) {
    return this.webhooks.list(tenant.organizationId, query.projectId);
  }

  @ApiOperation({ summary: 'Webhook 수정 (받을 주소, 알려줄 결과). 서명 secret은 유지' })
  @Patch(':webhookId')
  update(
    @CurrentTenant() tenant: TenantContext,
    @Param('webhookId') webhookId: string,
    @Body({ schema: updateWebhookSchema }) body: UpdateWebhookInput,
  ) {
    return this.webhooks.update(tenant.organizationId, webhookId, body);
  }

  @ApiOperation({ summary: 'Webhook 삭제 (이벤트 이력은 남는다)' })
  @Delete(':webhookId')
  @HttpCode(204)
  remove(@CurrentTenant() tenant: TenantContext, @Param('webhookId') webhookId: string) {
    return this.webhooks.remove(tenant.organizationId, webhookId);
  }

  @ApiOperation({ summary: 'Webhook 이벤트 전달 이력' })
  @Get(':webhookId/events')
  listEvents(
    @CurrentTenant() tenant: TenantContext,
    @Param('webhookId') webhookId: string,
    @Query({ schema: listWebhookEventsQuerySchema }) query: ListWebhookEventsQuery,
  ) {
    return this.webhooks.listEvents(tenant.organizationId, webhookId, query);
  }

  @ApiOperation({ summary: '실패한 Webhook 이벤트 재전송' })
  @Post('events/:eventId/redeliver')
  @HttpCode(202)
  redeliver(@CurrentTenant() tenant: TenantContext, @Param('eventId') eventId: string) {
    return this.webhooks.redeliver(tenant.organizationId, eventId);
  }
}
