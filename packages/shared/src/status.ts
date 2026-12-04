export type DeliveryStatusValue =
  | 'PENDING'
  | 'QUEUED'
  | 'SENDING'
  | 'SENT'
  | 'DELIVERED'
  | 'RETRY_WAIT'
  | 'FAILED'
  | 'CANCELED';

export type MessageStatusValue =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'PARTIALLY_FAILED'
  | 'FAILED'
  | 'CANCELED';

const ALLOWED_TRANSITIONS: Record<DeliveryStatusValue, readonly DeliveryStatusValue[]> = {
  // 발송 전에 FAILED가 되는 것은 채널이 비활성화되거나 삭제된 경우다.
  PENDING: ['QUEUED', 'SENDING', 'FAILED', 'CANCELED'],
  QUEUED: ['SENDING', 'FAILED', 'CANCELED'],
  SENDING: ['SENT', 'RETRY_WAIT', 'FAILED'],
  RETRY_WAIT: ['QUEUED', 'SENDING', 'FAILED', 'CANCELED'],
  SENT: ['DELIVERED'],
  DELIVERED: [],
  // 수동 재시도에서만 사용한다. 큐 등록(QUEUED)은 다른 발송과 같이 Dispatcher가 한다.
  FAILED: ['PENDING'],
  CANCELED: [],
};

export function canTransition(from: DeliveryStatusValue, to: DeliveryStatusValue): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

const IN_PROGRESS: readonly DeliveryStatusValue[] = ['PENDING', 'QUEUED', 'SENDING', 'RETRY_WAIT'];

/** Message 상태는 Delivery 상태들로부터 파생한다. */
export function deriveMessageStatus(statuses: readonly DeliveryStatusValue[]): MessageStatusValue {
  if (statuses.length === 0) {
    return 'PENDING';
  }

  const inProgress = statuses.filter((status) => IN_PROGRESS.includes(status)).length;
  const succeeded = statuses.filter((status) => status === 'SENT' || status === 'DELIVERED').length;
  const failed = statuses.filter((status) => status === 'FAILED').length;

  if (inProgress > 0) {
    return inProgress === statuses.length ? 'PENDING' : 'PROCESSING';
  }

  if (succeeded > 0 && failed > 0) {
    return 'PARTIALLY_FAILED';
  }

  if (succeeded > 0) {
    return 'COMPLETED';
  }

  if (failed > 0) {
    return 'FAILED';
  }

  return 'CANCELED';
}
