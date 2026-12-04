import { Injectable } from '@nestjs/common';
import { PrismaService } from '@notifyhub/database';
import type { TenantContext } from '../auth/auth.types.js';

@Injectable()
export class OrganizationService {
  constructor(private readonly prisma: PrismaService) {}

  async getMe(tenant: TenantContext) {
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: tenant.organizationId },
      select: { id: true, name: true },
    });

    return { userId: tenant.userId, role: tenant.role, organization };
  }
}
