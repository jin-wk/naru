import {
  type CreateChannelInput,
  createChannelSchema,
  listChannelsQuerySchema,
  type UpdateChannelInput,
  updateChannelSchema,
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
import { ChannelService } from './channel.service.js';

@ApiTags('Channels')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1/channels')
@UseGuards(ClerkAuthGuard, RolesGuard)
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

  @ApiOperation({ summary: '채널 수정 (이름, 사용 여부, 최대 시도, 설정, 자격 증명)' })
  @Patch(':channelId')
  update(
    @CurrentTenant() tenant: TenantContext,
    @Param('channelId') channelId: string,
    @Body({ schema: updateChannelSchema }) body: UpdateChannelInput,
  ) {
    return this.channels.update(tenant.organizationId, channelId, body);
  }

  @ApiOperation({ summary: '채널 삭제 (발송 이력은 남는다)' })
  @Delete(':channelId')
  @HttpCode(204)
  remove(@CurrentTenant() tenant: TenantContext, @Param('channelId') channelId: string) {
    return this.channels.remove(tenant.organizationId, channelId);
  }
}
