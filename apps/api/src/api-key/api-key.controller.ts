import { type CreateApiKeyInput, createApiKeySchema } from '@naru/contracts';
import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { SECURITY } from '../swagger.js';
import { ApiKeyService } from './api-key.service.js';

@ApiTags('API Keys')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1/projects/:projectId/api-keys')
@UseGuards(ClerkAuthGuard, RolesGuard)
export class ApiKeyController {
  constructor(private readonly apiKeys: ApiKeyService) {}

  @ApiOperation({ summary: 'API Key 발급 (원문은 이 응답에서만 노출)' })
  @Post()
  create(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Body({ schema: createApiKeySchema }) body: CreateApiKeyInput,
  ) {
    return this.apiKeys.create(tenant.organizationId, projectId, body);
  }

  @ApiOperation({ summary: 'API Key 목록' })
  @Get()
  list(@CurrentTenant() tenant: TenantContext, @Param('projectId') projectId: string) {
    return this.apiKeys.list(tenant.organizationId, projectId);
  }

  @ApiOperation({ summary: 'API Key 폐기' })
  @Delete(':apiKeyId')
  @HttpCode(204)
  async revoke(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Param('apiKeyId') apiKeyId: string,
  ): Promise<void> {
    await this.apiKeys.revoke(tenant.organizationId, projectId, apiKeyId);
  }
}
