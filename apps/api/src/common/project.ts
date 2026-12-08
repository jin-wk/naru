import type { PrismaService } from '@notifyhub/database';
import { AppException } from './app-exception.js';

export async function assertProjectInOrganization(
  prisma: PrismaService,
  organizationId: string,
  projectId: string,
): Promise<void> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, organizationId, deletedAt: null },
    select: { id: true },
  });

  if (!project) {
    throw AppException.notFound('Project not found');
  }
}
