import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@notifyhub/contracts';
import { Prisma, type PrismaService } from '@notifyhub/database';
import { AppException } from '../common/app-exception.js';

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60_000;

export interface IdempotentRequest {
  projectId: string;
  key: string;
  requestHash: string;
}

/** 저장된 응답이 있으면 반환한다. 같은 키를 다른 내용에 다시 쓰면 409다. */
export async function findReplay(
  prisma: PrismaService,
  { projectId, key, requestHash }: IdempotentRequest,
): Promise<Prisma.JsonValue | undefined> {
  const stored = await prisma.idempotencyKey.findUnique({
    where: { projectId_key: { projectId, key } },
  });

  if (!stored || stored.expiresAt <= new Date()) {
    return undefined;
  }

  if (stored.requestHash !== requestHash) {
    throw new AppException(
      ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      'Idempotency-Key was already used with a different request body',
      HttpStatus.CONFLICT,
    );
  }

  return stored.responseBody ?? undefined;
}

/**
 * 키를 선점한다. 트랜잭션이 커밋되기 전까지 같은 키의 동시 요청은 유니크 인덱스에서 대기하고,
 * 커밋 후에는 유니크 위반(P2002)이 된다. 롤백되면 흔적이 남지 않아 재시도할 수 있다.
 */
export async function claimKey(
  tx: Prisma.TransactionClient,
  organizationId: string,
  { projectId, key, requestHash }: IdempotentRequest,
): Promise<string> {
  await tx.idempotencyKey.deleteMany({
    where: { projectId, key, expiresAt: { lte: new Date() } },
  });

  const created = await tx.idempotencyKey.create({
    data: {
      organizationId,
      projectId,
      key,
      requestHash,
      expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    },
    select: { id: true },
  });

  return created.id;
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
