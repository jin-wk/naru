import type { Prisma } from '@notifyhub/database';
import { deriveMessageStatus } from '@notifyhub/shared';

/**
 * Message 상태를 Delivery 상태들로부터 다시 계산해 저장한다.
 * 같은 Message의 Delivery들이 동시에 끝나도 마지막 계산이 정확하도록 Message 행을 잠근다.
 */
export async function refreshMessageStatus(
  tx: Prisma.TransactionClient,
  messageId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM message WHERE id = ${messageId} FOR UPDATE`;

  const deliveries = await tx.delivery.findMany({
    where: { messageId },
    select: { status: true },
  });

  await tx.message.update({
    where: { id: messageId },
    data: { status: deriveMessageStatus(deliveries.map((delivery) => delivery.status)) },
  });
}
