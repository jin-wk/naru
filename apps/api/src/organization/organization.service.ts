import { Injectable } from '@nestjs/common';
import type { UpdateOrganizationInput } from '@notifyhub/contracts';
import { PrismaService } from '@notifyhub/database';
import type { TenantContext } from '../auth/auth.types.js';
import { AppException } from '../common/app-exception.js';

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

  /** 조직 이름은 소유자와 관리자만 바꾼다. */
  async rename(tenant: TenantContext, input: UpdateOrganizationInput) {
    if (tenant.role !== 'OWNER' && tenant.role !== 'ADMIN') {
      throw AppException.forbidden('Only owners and admins can change the organization');
    }

    return this.prisma.organization.update({
      where: { id: tenant.organizationId },
      data: { name: input.name },
      select: { id: true, name: true },
    });
  }
}
