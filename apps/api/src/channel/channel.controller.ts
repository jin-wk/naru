import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
import {
  type CreateChannelInput,
  createChannelSchema,
  listChannelsQuerySchema,
} from '@notifyhub/contracts';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { ChannelService } from './channel.service.js';

@Controller('v1/channels')
@UseGuards(ClerkAuthGuard)
export class ChannelController {
  constructor(private readonly channels: ChannelService) {}

  @Post()
  @HttpCode(201)
  create(
    @CurrentTenant() tenant: TenantContext,
    @Body({ schema: createChannelSchema }) body: CreateChannelInput,
  ) {
    return this.channels.create(tenant.organizationId, body);
  }

  @Get()
  list(
    @CurrentTenant() tenant: TenantContext,
    @Query({ schema: listChannelsQuerySchema }) query: { projectId: string },
  ) {
    return this.channels.list(tenant.organizationId, query.projectId);
  }
}
