import type { MonthlyQuota } from '@notifyhub/contracts';
import { Badge, Surface } from './ui';

const WARN_RATIO = 0.8;

/** 이번 달 발송량이 상한에 얼마나 가까운지. 가까워지면 색이 바뀌고, 넘기면 접수가 거절된다고 알린다. */
export function QuotaBar({ quota }: { quota: MonthlyQuota }) {
  const ratio = quota.limit > 0 ? quota.used / quota.limit : 1;
  const reached = quota.used >= quota.limit;
  const tone = reached ? 'bad' : ratio >= WARN_RATIO ? 'warn' : 'ok';
  const percent = Math.min(100, Math.round(ratio * 100));
  // 초기화 시각은 UTC 달 경계라서 지역에 따라 날짜가 다르다. 브라우저 시간대의 날짜와 시각으로 보여준다.
  const resets = new Date(quota.resetsAt).toLocaleString('ko-KR', {
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

  const counts = (
    <p className="text-sm tabular-nums">
      <span className="font-semibold">{quota.used.toLocaleString()}</span>
      <span className="text-muted"> / {quota.limit.toLocaleString()}건</span>
    </p>
  );

  // 여유가 있을 때는 한 줄로 줄여 개요의 첫 화면을 차지하지 않게 한다. 가까워지면 막대와 안내가 나온다.
  if (ratio < WARN_RATIO) {
    return (
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-sm text-muted">
        <span>이번 달 발송량</span>
        {counts}
        <span className="text-xs">조직 전체 · {resets} 초기화</span>
      </p>
    );
  }

  return (
    <Surface className={reached ? 'border-bad/40!' : ''}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <h2 className="font-semibold">이번 달 발송량</h2>
        {reached ? <Badge tone="red">상한 도달</Badge> : <Badge tone="amber">상한에 가까움</Badge>}
        <div className="ml-auto">{counts}</div>
      </div>
      <div className="px-4 pb-3">
        <div
          role="progressbar"
          aria-label="이번 달 발송량"
          aria-valuemin={0}
          aria-valuemax={quota.limit}
          aria-valuenow={Math.min(quota.used, quota.limit)}
          className="h-2 overflow-hidden rounded-full bg-raised"
        >
          <div className={`h-full rounded-full ${FILL[tone]}`} style={{ width: `${percent}%` }} />
        </div>
        <p className="mt-2 text-xs text-muted">
          {reached
            ? `상한에 도달해 새 발송을 받지 않습니다. ${resets}에 초기화됩니다.`
            : `조직 전체 기준이며 ${resets}에 초기화됩니다. 접수한 발송 수로 셉니다.`}
        </p>
      </div>
    </Surface>
  );
}

const FILL = { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad' } as const;
