// API와 Worker가 함께 쓰는 월 발송 상한. 같은 규칙을 두 곳에서 구현하지 않는다.
import type { Prisma } from './generated/client.js';

/** UTC 기준 달. 조직 시간대와 무관하게 모두에게 같은 날 초기화된다. */
export function periodOf(date: Date): string {
  return date.toISOString().slice(0, 7);
}

export function nextPeriodStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

/** 월 상한을 넘는다. HTTP와 무관한 오류라서 호출한 쪽이 응답이나 실행 기록으로 바꾼다. */
export class UsageLimitExceededError extends Error {
  constructor(
    readonly limit: number,
    readonly used: number,
    readonly requested: number,
    readonly resetsAt: Date,
  ) {
    super(`The monthly delivery limit (${limit}) would be exceeded`);
  }
}

type OrganizationDb = Pick<Prisma.TransactionClient, 'organization'>;

/** 조직의 월 상한. 조직에 값이 없으면 호출한 쪽이 넘기는 기본값을 쓴다. */
export async function monthlyLimitOf(
  db: OrganizationDb,
  organizationId: string,
  defaultLimit: number,
): Promise<number> {
  const organization = await db.organization.findUnique({
    where: { id: organizationId },
    select: { monthlyDeliveryLimit: true },
  });

  return organization?.monthlyDeliveryLimit ?? defaultLimit;
}

/**
 * 발송 접수와 같은 트랜잭션 안에서 부른다. 검사와 증가가 한 UPDATE라 동시 요청이 상한을 넘기지 못하고,
 * 이 뒤에서 실패하면 롤백되어 센 수도 함께 사라진다. 같은 조직의 접수는 이 행에서 짧게 순서대로 처리된다.
 */
export async function reserveUsage(
  tx: Prisma.TransactionClient,
  organizationId: string,
  count: number,
  defaultLimit: number,
): Promise<void> {
  const now = new Date();
  const period = periodOf(now);
  const limit = await monthlyLimitOf(tx, organizationId, defaultLimit);

  await tx.usageCounter.upsert({
    where: { organizationId_period: { organizationId, period } },
    create: { organizationId, period },
    update: {},
  });

  const { count: updated } = await tx.usageCounter.updateMany({
    where: { organizationId, period, deliveryCount: { lte: limit - count } },
    data: { deliveryCount: { increment: count } },
  });

  if (updated === 1) {
    return;
  }

  const { deliveryCount } = await tx.usageCounter.findUniqueOrThrow({
    where: { organizationId_period: { organizationId, period } },
  });

  throw new UsageLimitExceededError(limit, deliveryCount, count, nextPeriodStart(now));
}

/** 접수한 뒤 보내지 않기로 한(취소한) 수를 접수한 달에서 뺀다. */
export async function releaseUsage(
  tx: Prisma.TransactionClient,
  organizationId: string,
  count: number,
  at: Date,
): Promise<void> {
  await tx.usageCounter.updateMany({
    where: { organizationId, period: periodOf(at), deliveryCount: { gte: count } },
    data: { deliveryCount: { decrement: count } },
  });
}
