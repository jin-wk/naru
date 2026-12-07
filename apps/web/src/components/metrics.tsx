import type { Usage } from '@notifyhub/contracts';
import { successRate } from '../lib/format';

/** 지표는 카드 여러 장이 아니라 한 면을 나눠 보여준다. */
export function Metrics({ usage }: { usage: Usage }) {
  const { totals } = usage;
  const deliveries =
    totals.succeeded + totals.failed + totals.inProgress + totals.scheduled + totals.canceled;
  const items = [
    {
      label: '접수 메시지',
      value: usage.messages.toLocaleString(),
      note: `발송 ${deliveries.toLocaleString()}건`,
    },
    {
      label: '전달 성공률',
      value: successRate(totals),
      note: `성공 ${totals.succeeded.toLocaleString()}건`,
    },
    {
      label: '실패',
      value: totals.failed.toLocaleString(),
      note: '최종 실패',
      bad: totals.failed > 0,
    },
    {
      label: '진행 중',
      value: totals.inProgress.toLocaleString(),
      note:
        totals.scheduled > 0
          ? `예약 ${totals.scheduled.toLocaleString()}건은 제외`
          : '재시도 대기 포함',
    },
    {
      label: '응답 시간 p95',
      value: usage.p95AttemptMs === null ? '-' : `${usage.p95AttemptMs.toLocaleString()}ms`,
      note: 'Provider 호출',
    },
  ];

  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line lg:grid-cols-5">
      {items.map((item) => (
        <div key={item.label} className="bg-surface p-4 last:max-lg:col-span-2">
          <dt className="text-sm text-muted">{item.label}</dt>
          <dd
            className={`mt-1 text-3xl font-semibold tracking-tight ${item.bad ? 'text-bad' : ''}`}
          >
            {item.value}
          </dd>
          <dd className="mt-1 text-xs text-muted">{item.note}</dd>
        </div>
      ))}
    </dl>
  );
}
