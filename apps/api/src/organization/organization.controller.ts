import { Controller, Get, UseGuards } from '@nestjs/common';
import { PrismaService } from '@notifyhub/database';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';

@Controller('v1')
@UseGuards(ClerkAuthGuard)
export class OrganizationController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('me')
  async me(@CurrentTenant() tenant: TenantContext) {
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: tenant.organizationId },
      select: { id: true, name: true },
    });

    return { userId: tenant.userId, role: tenant.role, organization };
  }
}
