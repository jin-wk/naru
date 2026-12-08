import { Injectable } from '@nestjs/common';
import type { CreateProjectInput, UpdateProjectInput } from '@notifyhub/contracts';
import { Prisma, PrismaService } from '@notifyhub/database';
import type { TenantContext } from '../auth/auth.types.js';
import { AppException } from '../common/app-exception.js';
import { assertProjectInOrganization } from '../common/project.js';

const PUBLIC_FIELDS = { id: true, name: true, createdAt: true } as const;

@Injectable()
export class ProjectService {
  constructor(private readonly prisma: PrismaService) {}

  async create(organizationId: string, input: CreateProjectInput) {
    try {
      return await this.prisma.project.create({
        data: { organizationId, name: input.name },
        select: PUBLIC_FIELDS,
      });
    } catch (error) {
      throw toNameConflict(error);
    }
  }

  async list(organizationId: string) {
    const data = await this.prisma.project.findMany({
      where: { organizationId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: PUBLIC_FIELDS,
    });

    return { data };
  }

  async rename(tenant: TenantContext, projectId: string, input: UpdateProjectInput) {
    await this.assertManageable(tenant, projectId);

    try {
      return await this.prisma.project.update({
        where: { id: projectId },
        data: { name: input.name },
        select: PUBLIC_FIELDS,
      });
    } catch (error) {
      throw toNameConflict(error);
    }
  }

  /**
   * 메시지와 발송 이력이 남아야 하므로 표시만 한다. 같은 이름을 다시 쓸 수 있도록 이름을 바꿔 둔다.
   * API Key를 폐기하고 채널·캠페인·Webhook을 꺼서, 대기 중인 발송도 Worker가 보내지 않게 한다.
   */
  async remove(tenant: TenantContext, projectId: string): Promise<void> {
    await this.assertManageable(tenant, projectId);

    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      const project = await tx.project.findUniqueOrThrow({ where: { id: projectId } });

      await tx.project.update({
        where: { id: projectId },
        data: { deletedAt: now, name: `${project.name} (deleted ${projectId})` },
      });
      await tx.apiKey.updateMany({
        where: { projectId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.channel.updateMany({
        where: { projectId, deletedAt: null },
        data: { deletedAt: now, enabled: false },
      });
      await tx.campaign.updateMany({
        where: { projectId },
        data: { enabled: false, nextRunAt: null },
      });
      await tx.webhookEndpoint.updateMany({
        where: { projectId, deletedAt: null },
        data: { deletedAt: now, enabled: false },
      });
    });
  }

  /** 프로젝트 수정·삭제는 소유자와 관리자만 한다. */
  private async assertManageable(tenant: TenantContext, projectId: string): Promise<void> {
    if (tenant.role !== 'OWNER' && tenant.role !== 'ADMIN') {
      throw AppException.forbidden('Only owners and admins can change projects');
    }

    await assertProjectInOrganization(this.prisma, tenant.organizationId, projectId);
  }
}

function toNameConflict(error: unknown): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return AppException.conflict('A project with this name already exists');
  }

  return error;
}
