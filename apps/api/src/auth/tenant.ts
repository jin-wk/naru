import type { MemberRole, Prisma, PrismaService } from '@naru/database';
import type { TenantContext } from './auth.types.js';

/** 토큰에서 활성화된 Clerk 조직. */
export interface ClerkOrg {
  id: string;
  slug?: string;
  isAdmin: boolean;
}

/** 세션 토큰의 활성 조직을 읽는다. v2 토큰은 `o`에, v1 토큰은 `org_*`에 담겨 온다. 없으면 개인 계정이다. */
export function clerkOrgFrom(payload: Record<string, unknown>): ClerkOrg | undefined {
  const v2 = payload.o as { id?: string; slg?: string; rol?: string } | undefined;
  const id = v2?.id ?? (payload.org_id as string | undefined);

  if (!id) {
    return undefined;
  }

  const role = v2?.rol ?? (payload.org_role as string | undefined);

  return {
    id,
    slug: v2?.slg ?? (payload.org_slug as string | undefined),
    isAdmin: role?.replace(/^org:/, '') === 'admin',
  };
}

/**
 * 요청의 조직(Tenant)을 정한다. 활성 Clerk 조직이 있으면 그 조직, 없으면 개인 조직이다.
 * 개인 조직은 처음 로그인할 때, 팀 조직은 처음 접속한 멤버가 있을 때 만든다.
 */
export async function resolveTenant(
  prisma: PrismaService,
  userId: string,
  clerkOrg?: ClerkOrg,
): Promise<TenantContext> {
  const existing = await findMember(prisma, userId, clerkOrg);

  // 역할까지 맞으면 잠금 없이 끝낸다.
  if (existing && (!clerkOrg || existing.role === roleFor(clerkOrg))) {
    return toContext(userId, existing);
  }

  return prisma.$transaction(async (tx) => {
    // 동시 요청이 조직을 중복 생성하지 않도록 잠근다.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${clerkOrg?.id ?? userId}))`;

    const member = clerkOrg
      ? await joinClerkOrg(tx, userId, clerkOrg)
      : ((await findMember(tx, userId)) ?? (await createPersonal(tx, userId)));

    return toContext(userId, member);
  });
}

function findMember(db: Prisma.TransactionClient, userId: string, clerkOrg?: ClerkOrg) {
  return db.organizationMember.findFirst({
    // 개인 계정은 팀 조직에 남은 멤버 행으로 들어가지 못해야 한다. Clerk에서 내보낸 사람의 행은 남는다.
    where: { clerkUserId: userId, organization: { clerkOrgId: clerkOrg?.id ?? null } },
    orderBy: { createdAt: 'asc' },
  });
}

/** 팀 조직의 역할은 Clerk을 그대로 따른다. */
function roleFor(clerkOrg: ClerkOrg): MemberRole {
  return clerkOrg.isAdmin ? 'ADMIN' : 'MEMBER';
}

async function joinClerkOrg(tx: Prisma.TransactionClient, userId: string, clerkOrg: ClerkOrg) {
  const organization = await tx.organization.upsert({
    where: { clerkOrgId: clerkOrg.id },
    // 팀 조직의 이름은 Clerk이 보여 준다. 여기 값은 DB에서 알아보기 위한 것이다.
    create: { clerkOrgId: clerkOrg.id, name: clerkOrg.slug ?? '팀' },
    update: {},
  });
  const key = { organizationId: organization.id, clerkUserId: userId };
  const role = roleFor(clerkOrg);

  return tx.organizationMember.upsert({
    where: { organizationId_clerkUserId: key },
    create: { ...key, role },
    update: { role },
  });
}

async function createPersonal(tx: Prisma.TransactionClient, userId: string) {
  const organization = await tx.organization.create({ data: { name: '개인' } });

  return tx.organizationMember.create({
    data: { organizationId: organization.id, clerkUserId: userId, role: 'ADMIN' },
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
