import { channelLabel, formatDate } from '../lib/format';
import { isScheduled } from '../lib/queries';
import type { Attempt, Delivery, DeliveryStatus, Message, MessageStatus } from '../lib/types';
import { ChannelIcon } from './icons';
import { Badge } from './ui';

type Tone = NonNullable<Parameters<typeof Badge>[0]['tone']>;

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
  FAILED_RETRYABLE: ['실패, 재시도 가능', 'amber'],
  FAILED_PERMANENT: ['영구 실패', 'red'],
  TIMED_OUT: ['시간 초과', 'red'],
  CANCELED: ['취소', 'gray'],
};

export function StatusBadge({ status }: { status: keyof typeof STATUS }) {
  const [label, tone] = STATUS[status];

  return <Badge tone={tone}>{label}</Badge>;
}

/** 예약을 기다리는 메시지는 '대기' 대신 예약 시각과 함께 보여준다. */
export function MessageStatusBadge({ message }: { message: Message }) {
  if (isScheduled(message)) {
    return (
      <span title={`${formatDate(message.scheduledAt)}에 보냅니다`}>
        <Badge tone="blue">예약됨</Badge>
      </span>
    );
  }

  return <StatusBadge status={message.status} />;
}

const TONE_STYLES: Record<Tone, string> = {
  green: 'border-ok/30 bg-ok-soft text-ok',
  gray: 'border-line bg-raised text-muted',
  red: 'border-bad/30 bg-bad-soft text-bad',
  amber: 'border-warn/30 bg-warn-soft text-warn',
  blue: 'border-info/30 bg-info-soft text-info',
};

export const statusStyle = (status: keyof typeof STATUS) => TONE_STYLES[STATUS[status][1]];

/** 목록에서 한 메시지가 어느 채널까지 갔는지 한 줄로 보여준다. 색은 Delivery 상태다. */
export function RouteChips({ deliveries }: { deliveries: Delivery[] }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {deliveries.map((delivery) => (
        <li
          key={delivery.id}
          title={STATUS[delivery.status][0]}
          className={`inline-flex max-w-44 items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium ${statusStyle(delivery.status)}`}
        >
          <ChannelIcon type={delivery.channel.type} className="size-3.5" />
          <span className="truncate">{channelLabel(delivery.channel.name)}</span>
          <span className="sr-only">{STATUS[delivery.status][0]}</span>
        </li>
      ))}
    </ul>
  );
}
