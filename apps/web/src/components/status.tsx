import { channelLabel, formatDate } from '../lib/format';
import { isScheduled } from '../lib/queries';
import type {
  Attempt,
  Batch,
  BatchStatus,
  CampaignRunStatus,
  Delivery,
  DeliveryStatus,
  Message,
  MessageStatus,
} from '../lib/types';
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

const BATCH_STATUS: Record<BatchStatus, [string, Tone]> = {
  SCHEDULED: ['예약됨', 'blue'],
  EXPANDING: ['준비 중', 'blue'],
  PROCESSING: ['발송 중', 'blue'],
  COMPLETED: ['완료', 'green'],
  COMPLETED_WITH_FAILURES: ['일부 실패', 'amber'],
  CANCELED: ['취소', 'gray'],
};

const RUN_STATUS: Record<CampaignRunStatus, [string, Tone]> = {
  CREATED: ['실행됨', 'green'],
  SKIPPED: ['건너뜀', 'amber'],
  FAILED: ['실패', 'red'],
};

export function CampaignRunBadge({ status }: { status: CampaignRunStatus }) {
  const [label, tone] = RUN_STATUS[status];

  return <Badge tone={tone}>{label}</Badge>;
}

export function BatchStatusBadge({ status }: { status: BatchStatus }) {
  const [label, tone] = BATCH_STATUS[status];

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

const ROUTE_CHIPS = 2;

/** 색을 구분하기 어려워도 상태가 읽히도록 칩 앞에 붙이는 기호 */
const TONE_MARK: Record<Tone, string> = {
  green: '✓',
  red: '✕',
  amber: '!',
  blue: '…',
  gray: '–',
};

/** 위험한 것부터. 접히는 칩에 실패가 숨지 않도록 정렬에 쓴다. */
const TONE_RANK: Record<Tone, number> = { red: 0, amber: 1, blue: 2, gray: 3, green: 4 };

const toneOf = (status: DeliveryStatus) => STATUS[status][1];

/**
 * 목록에서 한 메시지가 어느 채널까지 갔는지 보여준다. 색은 Delivery 상태다.
 * 칩 너비를 고정하고 두 개까지만 보여, 행마다 줄이 맞고 높이가 같다. 나머지는 `+N`에 모은다.
 * 실패를 먼저 보여주므로 접힌 칩이 더 심각한 상태인 일은 없다.
 */
export function RouteChips({ deliveries }: { deliveries: Delivery[] }) {
  const sorted = [...deliveries].sort(
    (a, b) => TONE_RANK[toneOf(a.status)] - TONE_RANK[toneOf(b.status)],
  );
  const shown = sorted.slice(0, ROUTE_CHIPS);
  const hidden = sorted.slice(ROUTE_CHIPS);
  const hiddenText = hidden
    .map((delivery) => `${channelLabel(delivery.channel.name)} · ${STATUS[delivery.status][0]}`)
    .join('\n');

  return (
    <ul className="flex flex-wrap gap-1.5 md:flex-nowrap">
      {shown.map((delivery) => (
        <li
          key={delivery.id}
          title={`${channelLabel(delivery.channel.name)} · ${STATUS[delivery.status][0]}`}
          className={`inline-flex w-36 shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium ${statusStyle(delivery.status)}`}
        >
          <ChannelIcon type={delivery.channel.type} className="size-3.5" />
          <span className="min-w-0 flex-1 truncate">{channelLabel(delivery.channel.name)}</span>
          <span aria-hidden="true">{TONE_MARK[toneOf(delivery.status)]}</span>
          <span className="sr-only">{STATUS[delivery.status][0]}</span>
        </li>
      ))}
      {hidden.length > 0 && (
        <li
          title={hiddenText}
          className={`inline-flex shrink-0 items-center rounded-md border px-2 py-1 text-xs font-medium ${statusStyle(hidden[0]?.status ?? 'CANCELED')}`}
        >
          +{hidden.length}
          <span className="sr-only">개 채널: {hiddenText.replaceAll('\n', ', ')}</span>
        </li>
      )}
    </ul>
  );
}

const SEGMENTS = [
  ['completed', 'bg-ok', '성공'],
  ['failed', 'bg-bad', '실패'],
  ['pending', 'bg-info', '진행 중'],
] as const;

/** 받는 사람 전체 대비 성공, 실패, 진행 중의 비율. 아직 펼치지 않은 수는 빈 칸으로 남는다. */
export function BatchProgress({ batch }: { batch: Batch }) {
  const done = batch.messages.completed + batch.messages.failed;
  const label = `${done.toLocaleString()} / ${batch.total.toLocaleString()}`;

  return (
    <div className="min-w-40">
      <div
        role="progressbar"
        aria-label="발송 진행"
        aria-valuemin={0}
        aria-valuemax={batch.total}
        aria-valuenow={done}
        className="flex h-2 overflow-hidden rounded-full bg-raised"
      >
        {SEGMENTS.map(([key, color]) => (
          <div
            key={key}
            className={color}
            style={{ width: `${(batch.messages[key] / batch.total) * 100}%` }}
          />
        ))}
      </div>
      <p className="mt-1 text-xs tabular-nums text-muted">
        {label}건 처리
        {batch.messages.failed > 0 && (
          <span className="text-bad"> · 실패 {batch.messages.failed.toLocaleString()}</span>
        )}
      </p>
    </div>
  );
}
