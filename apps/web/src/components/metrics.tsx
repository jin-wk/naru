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

const SKELETON_CARDS = ['messages', 'rate', 'failed', 'progress', 'p95'];

/** 지표와 차트가 올 자리를 같은 크기로 잡아 두어, 데이터가 도착해도 아래 내용이 밀리지 않는다. */
export function MetricsSkeleton() {
  return (
    <div role="status" className="space-y-6">
      <span className="sr-only">불러오는 중...</span>
      <div
        aria-hidden="true"
        className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line lg:grid-cols-5"
      >
        {SKELETON_CARDS.map((card) => (
          <div key={card} className="space-y-2 bg-surface p-4 last:max-lg:col-span-2">
            <div className="h-4 w-20 rounded bg-raised motion-safe:animate-pulse" />
            <div className="h-9 w-16 rounded bg-raised motion-safe:animate-pulse" />
            <div className="h-3 w-24 rounded bg-raised motion-safe:animate-pulse" />
          </div>
        ))}
      </div>
      <div
        aria-hidden="true"
        className="h-72 rounded-xl border border-line bg-surface motion-safe:animate-pulse"
      />
    </div>
  );
}
