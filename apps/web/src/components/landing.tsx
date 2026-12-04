import type { ChannelType } from '@notifyhub/contracts';
import type { CSSProperties, ReactNode } from 'react';
import type { Attempt, DeliveryStatus } from '../lib/types';
import { Brand } from './brand';
import { DashboardPreview } from './dashboard-preview';
import { CHANNEL_NAMES, ChannelIcon } from './icons';
import { StatusBadge, statusStyle } from './status';

const REQUEST = `POST /v1/messages
Authorization: Bearer nh_live_...

{
  "text": "주문 1024가 접수됐습니다",
  "targets": [
    { "channelId": "slack-채널" },
    { "channelId": "discord-채널" },
    { "channelId": "email-채널", "to": "kim@example.com" }
  ]
}`;

const EXAMPLE_ROUTE: {
  type: ChannelType;
  name: string;
  status: DeliveryStatus;
  attempts: { status: Attempt['status']; note: string }[];
}[] = [
  {
    type: 'SLACK',
    name: '#orders',
    status: 'SENT',
    attempts: [{ status: 'SUCCEEDED', note: '1회차' }],
  },
  {
    type: 'DISCORD',
    name: '운영 알림',
    status: 'SENT',
    attempts: [
      { status: 'FAILED_RETRYABLE', note: '1회차 HTTP 500' },
      { status: 'SUCCEEDED', note: '2회차' },
    ],
  },
  {
    type: 'EMAIL',
    name: 'kim@example.com',
    status: 'RETRY_WAIT',
    attempts: [{ status: 'TIMED_OUT', note: '1회차' }],
  },
];

/** 로그인 전 첫 화면. action은 상태에 따라 로그인 버튼이나 설정 안내가 된다. */
export function Landing({ headerAction, action }: { headerAction?: ReactNode; action: ReactNode }) {
  return (
    <div className="mx-auto flex min-h-screen max-w-6xl flex-col px-5 md:px-8">
      <header className="flex items-center justify-between gap-4 py-5">
        <Brand />
        {headerAction}
      </header>

      <main className="flex-1">
        <section className="grid items-start gap-12 py-12 lg:grid-cols-2 lg:py-20">
          <div className="space-y-6 lg:pt-12">
            <h1 className="text-4xl leading-tight font-bold tracking-tight md:text-5xl md:leading-tight">
              알림 발송부터
              <br />
              결과 확인까지
              <br />
              API 하나로
            </h1>
            <p className="max-w-md text-lg text-muted">
              여러 채널을 한 번에 연결합니다.
              <br />
              실패한 알림은 자동으로 다시 시도합니다.
            </p>
            <div className="flex flex-wrap items-center gap-3">{action}</div>
          </div>
          <ExampleRoute />
        </section>

        <section className="border-t border-line py-14">
          <div className="mb-8 space-y-2">
            <h2 className="text-2xl font-semibold tracking-tight">발송 현황을 한눈에</h2>
            <p className="text-muted">
              성공률과 실패 건수, 시간대별 발송 추이를 한 화면에서 확인합니다.
            </p>
          </div>
          <DashboardPreview />
        </section>
      </main>

      <footer className="border-t border-line py-6 text-sm text-muted">NotifyHub</footer>
    </div>
  );
}

/** 요청 하나가 채널별 Delivery로 갈라지는 모습. 대시보드의 상태 표시를 그대로 쓴다. */
function ExampleRoute() {
  return (
    <figure className="min-w-0">
      <pre className="overflow-x-auto rounded-xl border border-line bg-surface p-4 font-mono text-xs leading-relaxed">
        {REQUEST}
      </pre>
      <ol className="route">
        {EXAMPLE_ROUTE.map((delivery, index) => (
          <li
            key={delivery.type}
            className="route-enter flow-root"
            style={{ '--order': index } as CSSProperties}
          >
            <div className="mt-2 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface p-3">
              <span
                className={`grid size-9 place-items-center rounded-lg border ${statusStyle(delivery.status)}`}
              >
                <ChannelIcon type={delivery.type} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{delivery.name}</p>
                <p className="text-xs text-muted">{CHANNEL_NAMES[delivery.type]}</p>
              </div>
              <StatusBadge status={delivery.status} />
              <ul className="flex w-full flex-wrap gap-x-4 gap-y-1 pl-12 text-xs text-muted">
                {delivery.attempts.map((attempt) => (
                  <li key={attempt.note} className="flex items-center gap-1.5">
                    {attempt.note}
                    <StatusBadge status={attempt.status} />
                  </li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ol>
      <figcaption className="text-xs text-muted">
        예시입니다. 실제 결과는 메시지 상세 화면에서 채널별 시도 이력으로 확인합니다.
      </figcaption>
    </figure>
  );
}
