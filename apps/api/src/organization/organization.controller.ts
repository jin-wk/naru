import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '@notifyhub/database';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { SECURITY } from '../swagger.js';

@ApiTags('Organization')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1')
@UseGuards(ClerkAuthGuard)
export class OrganizationController {
  constructor(private readonly prisma: PrismaService) {}

  @ApiOperation({ summary: '내 사용자와 조직 정보' })
  @Get('me')
  async me(@CurrentTenant() tenant: TenantContext) {
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: tenant.organizationId },
      select: { id: true, name: true },
    });

    return { userId: tenant.userId, role: tenant.role, organization };
  }
}
