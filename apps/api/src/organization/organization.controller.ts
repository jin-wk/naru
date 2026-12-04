import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { SECURITY } from '../swagger.js';
import { OrganizationService } from './organization.service.js';

@ApiTags('Organization')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1')
@UseGuards(ClerkAuthGuard)
export class OrganizationController {
  constructor(private readonly organizations: OrganizationService) {}

  @ApiOperation({ summary: '내 사용자와 조직 정보' })
  @Get('me')
  me(@CurrentTenant() tenant: TenantContext) {
    return this.organizations.getMe(tenant);
  }
}
