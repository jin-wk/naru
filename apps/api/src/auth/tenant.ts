import type { PrismaService } from '@notifyhub/database';
import type { TenantContext } from './auth.types.js';

/**
 * Clerk 사용자의 조직을 찾고, 처음 로그인한 사용자에게는 개인 조직을 만든다.
 * 동시 요청이 조직을 중복 생성하지 않도록 사용자 단위 advisory lock을 건다.
 */
export async function resolveTenant(prisma: PrismaService, userId: string): Promise<TenantContext> {
  const existing = await prisma.organizationMember.findFirst({
    where: { clerkUserId: userId },
    orderBy: { createdAt: 'asc' },
  });

  if (existing) {
    return toContext(userId, existing);
  }

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;

    const raced = await tx.organizationMember.findFirst({
      where: { clerkUserId: userId },
      orderBy: { createdAt: 'asc' },
    });

    if (raced) {
      return toContext(userId, raced);
    }

    const organization = await tx.organization.create({ data: { name: 'Personal' } });
    const member = await tx.organizationMember.create({
      data: { organizationId: organization.id, clerkUserId: userId, role: 'OWNER' },
    });

    return toContext(userId, member);
  });
}

function toContext(
  userId: string,
  member: { id: string; organizationId: string; role: TenantContext['role'] },
): TenantContext {
  return {
    userId,
    organizationId: member.organizationId,
    memberId: member.id,
    role: member.role,
  };
}
