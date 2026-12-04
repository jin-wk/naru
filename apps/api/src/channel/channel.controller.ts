import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type CreateChannelInput,
  createChannelSchema,
  listChannelsQuerySchema,
} from '@notifyhub/contracts';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { SECURITY } from '../swagger.js';
import { ChannelService } from './channel.service.js';

@ApiTags('Channels')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1/channels')
@UseGuards(ClerkAuthGuard)
export class ChannelController {
  constructor(private readonly channels: ChannelService) {}

  @ApiOperation({ summary: '채널 생성' })
  @Post()
  @HttpCode(201)
  create(
    @CurrentTenant() tenant: TenantContext,
    @Body({ schema: createChannelSchema }) body: CreateChannelInput,
  ) {
    return this.channels.create(tenant.organizationId, body);
  }

  @ApiOperation({ summary: '프로젝트의 채널 목록' })
  @Get()
  list(
    @CurrentTenant() tenant: TenantContext,
    @Query({ schema: listChannelsQuerySchema }) query: { projectId: string },
  ) {
    return this.channels.list(tenant.organizationId, query.projectId);
  }
}
