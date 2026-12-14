import type { UpdateOrganizationInput } from '@naru/contracts';
import { PrismaService } from '@naru/database';
import { Injectable } from '@nestjs/common';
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

  async rename(tenant: TenantContext, input: UpdateOrganizationInput) {
    return this.prisma.organization.update({
      where: { id: tenant.organizationId },
      data: { name: input.name },
      select: { id: true, name: true },
    });
  }
}
