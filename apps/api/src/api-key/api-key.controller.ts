import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { type CreateApiKeyInput, createApiKeySchema } from '@notifyhub/contracts';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { ApiKeyService } from './api-key.service.js';

@Controller('v1/projects/:projectId/api-keys')
@UseGuards(ClerkAuthGuard)
export class ApiKeyController {
  constructor(private readonly apiKeys: ApiKeyService) {}

  @Post()
  create(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Body({ schema: createApiKeySchema }) body: CreateApiKeyInput,
  ) {
    return this.apiKeys.create(tenant.organizationId, projectId, body);
  }

  @Get()
  list(@CurrentTenant() tenant: TenantContext, @Param('projectId') projectId: string) {
    return this.apiKeys.list(tenant.organizationId, projectId);
  }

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
