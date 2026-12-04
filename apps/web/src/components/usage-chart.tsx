import type { DeliveryCounts, Usage } from '@notifyhub/contracts';
import { useState } from 'react';

// 아래에서 위로 쌓는 순서. 색은 계열이 아니라 상태에 고정한다.
const SERIES = [
  { key: 'succeeded', label: '성공', color: 'bg-chart-succeeded' },
  { key: 'inProgress', label: '진행 중', color: 'bg-chart-progress' },
  { key: 'failed', label: '실패', color: 'bg-chart-failed' },
] as const;

const hour = new Intl.DateTimeFormat('ko-KR', { hour: 'numeric' });
const day = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric' });

const total = (counts: DeliveryCounts) => counts.succeeded + counts.inProgress + counts.failed;

/** 눈금이 정수가 되도록 4의 배수인 깔끔한 상한을 고른다. */
function niceMax(value: number) {
  const step = [1, 2, 5].flatMap((base) => [0, 1, 2, 3, 4, 5, 6].map((e) => base * 10 ** e));

  return 4 * (step.sort((a, b) => a - b).find((size) => size * 4 >= value) ?? value);
}

/** 가리키는 막대 바로 옆에 둔다. 오른쪽 절반에서는 왼쪽으로 열어 차트를 벗어나지 않는다. */
function tooltipPosition(index: number, count: number) {
  return index < count / 2
    ? { left: `${((index + 1) / count) * 100}%` }
    : { right: `${((count - index) / count) * 100}%` };
}

export function UsageChart({ usage }: { usage: Usage }) {
  const [active, setActive] = useState<number | null>(null);
  const max = niceMax(Math.max(...usage.series.map(total), 1));
  const format = usage.range === '24h' ? hour : day;
  const label = (start: string) => format.format(new Date(start));
  const shown = active === null ? null : usage.series[active];
  const every = usage.range === '7d' ? 1 : usage.range === '24h' ? 4 : 5;

  return (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">발송 추이</h2>
        <ul className="flex gap-4 text-xs text-muted">
          {SERIES.map((series) => (
            <li key={series.key} className="flex items-center gap-1.5">
              <span aria-hidden="true" className={`size-2.5 rounded-sm ${series.color}`} />
              {series.label}
            </li>
          ))}
        </ul>
      </div>

      <div className="flex gap-2">
        <div
          aria-hidden="true"
          className="flex h-48 w-8 shrink-0 flex-col justify-between text-right text-xs tabular-nums text-muted"
        >
          {[4, 3, 2, 1, 0].map((tick) => (
            <span key={tick} className="h-0 -translate-y-2">
              {((max / 4) * tick).toLocaleString('ko-KR', { notation: 'compact' })}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-0 flex h-48 flex-col justify-between"
          >
            {[4, 3, 2, 1, 0].map((tick) => (
              <span key={tick} className="h-px bg-line" />
            ))}
          </div>

          <div className="relative flex h-48 items-stretch gap-0.5">
            {usage.series.map((bucket, index) => (
              <button
                key={bucket.start}
                type="button"
                aria-label={`${label(bucket.start)} ${SERIES.map((s) => `${s.label} ${bucket[s.key]}`).join(', ')}`}
                onPointerEnter={() => setActive(index)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(index)}
                onBlur={() => setActive(null)}
                className={`flex min-w-0 flex-1 cursor-default flex-col-reverse items-center gap-0.5 ${active === index ? 'bg-raised/70' : ''}`}
              >
                {SERIES.filter((series) => bucket[series.key] > 0).map((series, position, list) => (
                  <span
                    key={series.key}
                    className={`w-full max-w-6 ${series.color} ${position === list.length - 1 ? 'rounded-t' : ''}`}
                    style={{ height: `${(bucket[series.key] / max) * 100}%`, minHeight: 2 }}
                  />
                ))}
              </button>
            ))}
          </div>

          <div aria-hidden="true" className="mt-1.5 flex gap-0.5 text-xs text-muted">
            {usage.series.map((bucket, index) => (
              <span
                key={bucket.start}
                className="flex min-w-0 flex-1 justify-center whitespace-nowrap"
              >
                {(usage.series.length - 1 - index) % every === 0 ? label(bucket.start) : ''}
              </span>
            ))}
          </div>

          {shown && (
            <div
              className="pointer-events-none absolute top-2 z-10 w-36 rounded-md border border-line bg-raised p-2.5 text-xs"
              style={tooltipPosition(active as number, usage.series.length)}
            >
              <p className="mb-1 font-semibold">{label(shown.start)}</p>
              {SERIES.map((series) => (
                <p key={series.key} className="flex items-center gap-1.5">
                  <span aria-hidden="true" className={`size-2 rounded-sm ${series.color}`} />
                  <span className="flex-1 text-muted">{series.label}</span>
                  <span className="tabular-nums">{shown[series.key]}</span>
                </p>
              ))}
            </div>
          )}
        </div>
      </div>

      <details className="text-sm">
        <summary className="text-muted">표로 보기</summary>
        <div className="mt-2 max-h-56 overflow-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>구간</th>
                {SERIES.map((series) => (
                  <th key={series.key}>{series.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {usage.series.map((bucket) => (
                <tr key={bucket.start}>
                  <td>{label(bucket.start)}</td>
                  {SERIES.map((series) => (
                    <td key={series.key} className="tabular-nums">
                      {bucket[series.key]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
