import type { Attempt, DeliveryStatus, MessageStatus } from '../lib/types';
import { Badge } from './ui';

type Tone = Parameters<typeof Badge>[0]['tone'];

const STATUS: Record<MessageStatus | DeliveryStatus | Attempt['status'], [string, Tone]> = {
  PENDING: ['대기', 'gray'],
  QUEUED: ['대기열', 'gray'],
  PROCESSING: ['처리 중', 'blue'],
  SENDING: ['발송 중', 'blue'],
  STARTED: ['진행 중', 'blue'],
  RETRY_WAIT: ['재시도 대기', 'amber'],
  PARTIALLY_FAILED: ['일부 실패', 'amber'],
  COMPLETED: ['완료', 'green'],
  SENT: ['발송됨', 'green'],
  DELIVERED: ['전달됨', 'green'],
  SUCCEEDED: ['성공', 'green'],
  FAILED: ['실패', 'red'],
  FAILED_RETRYABLE: ['실패(재시도 가능)', 'amber'],
  FAILED_PERMANENT: ['영구 실패', 'red'],
  TIMED_OUT: ['시간 초과', 'red'],
  CANCELED: ['취소', 'gray'],
};

export function StatusBadge({ status }: { status: keyof typeof STATUS }) {
  const [label, tone] = STATUS[status];

  return <Badge tone={tone}>{label}</Badge>;
}
