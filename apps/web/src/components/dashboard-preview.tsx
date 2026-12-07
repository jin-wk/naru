import type { DeliveryCounts, Usage } from '@notifyhub/contracts';
import { Metrics } from './metrics';
import { Surface } from './ui';
import { UsageChart } from './usage-chart';

// 시간대별 [성공, 실패]. 소개 화면에 보여주는 예시 값이다.
const HOURS: [number, number][] = [
  [12, 0],
  [9, 0],
  [7, 0],
  [5, 0],
  [4, 0],
  [6, 0],
  [11, 0],
  [18, 0],
  [31, 1],
  [44, 0],
  [52, 0],
  [47, 0],
  [38, 0],
  [49, 2],
  [57, 0],
  [53, 0],
  [46, 0],
  [41, 0],
  [35, 6],
  [33, 1],
  [28, 0],
  [24, 0],
  [19, 0],
  [15, 0],
];

function example(): Usage {
  const thisHour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const series = HOURS.map(([succeeded, failed], index) => ({
    start: new Date(thisHour - (HOURS.length - 1 - index) * 3_600_000).toISOString(),
    succeeded,
    failed,
    inProgress: index === HOURS.length - 1 ? 3 : 0,
    scheduled: 0,
    canceled: 0,
  }));
  const sum = (key: keyof DeliveryCounts) => series.reduce((total, item) => total + item[key], 0);
  const totals = {
    succeeded: sum('succeeded'),
    failed: sum('failed'),
    inProgress: sum('inProgress'),
    scheduled: 0,
    canceled: 0,
  };

  return {
    range: '24h',
    from: series[0]?.start ?? '',
    to: new Date(thisHour + 3_600_000).toISOString(),
    messages: 512,
    totals,
    p95AttemptMs: 420,
    series,
    channels: [],
    recentFailures: [],
  };
}

const EXAMPLE = example();

/** 설명 대신 실제 대시보드 구성 요소를 예시 값으로 보여준다. */
export function DashboardPreview() {
  return (
    <figure className="space-y-4">
      <Metrics usage={EXAMPLE} />
      <Surface className="overflow-visible!">
        <UsageChart usage={EXAMPLE} />
      </Surface>
      <figcaption className="text-xs text-muted">이해를 돕기 위한 예시 데이터입니다.</figcaption>
    </figure>
  );
}
