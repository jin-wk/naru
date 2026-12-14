import { type UpdateOrganizationInput, updateOrganizationSchema } from '@naru/contracts';
import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { SECURITY } from '../swagger.js';
import { OrganizationService } from './organization.service.js';

@ApiTags('Organization')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1')
@UseGuards(ClerkAuthGuard, RolesGuard)
export class OrganizationController {
  constructor(private readonly organizations: OrganizationService) {}

  @ApiOperation({ summary: '내 사용자와 조직 정보' })
  @Get('me')
  me(@CurrentTenant() tenant: TenantContext) {
    return this.organizations.getMe(tenant);
  }

  @ApiOperation({ summary: '조직 이름 변경 (관리자)' })
  @Patch('organization')
  rename(
    @CurrentTenant() tenant: TenantContext,
    @Body({ schema: updateOrganizationSchema }) body: UpdateOrganizationInput,
  ) {
    return this.organizations.rename(tenant, body);
  }
}
