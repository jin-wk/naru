import type { Usage, UsageRange } from '@notifyhub/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { CHANNEL_NAMES, ChannelIcon } from '../components/icons';
import { Metrics, MetricsSkeleton } from '../components/metrics';
import { QuotaBar } from '../components/quota';
import {
  Badge,
  Button,
  EmptyState,
  ErrorMessage,
  PageHeader,
  Segmented,
  Surface,
} from '../components/ui';
import { UsageChart } from '../components/usage-chart';
import { useApi } from '../lib/api';
import { channelLabel, formatRelative, successRate } from '../lib/format';
import {
  messagesPath,
  queryKeys,
  useApiKeys,
  useChannels,
  useMessages,
  useQuota,
  useUsage,
} from '../lib/queries';

const RANGES = [
  { value: '24h', label: '24시간' },
  { value: '7d', label: '7일' },
  { value: '30d', label: '30일' },
] as const;

export function OverviewPage() {
  const { projectId } = useParams({ from: '/projects/$projectId' });

  return <Overview key={projectId} projectId={projectId} />;
}

function Overview({ projectId }: { projectId: string }) {
  const [range, setRange] = useState<UsageRange>('24h');
  const usage = useUsage(projectId, range);
  const messages = useMessages(projectId);
  const quota = useQuota();
  const empty = messages.data?.pages[0]?.data.length === 0;

  return (
    <>
      <PageHeader
        title="개요"
        description="선택한 기간에 접수한 메시지의 발송 결과입니다."
        action={<Segmented label="기간" options={RANGES} value={range} onChange={setRange} />}
      />
      {quota.data && <QuotaBar quota={quota.data} />}
      {empty && <Onboarding projectId={projectId} />}
      <ErrorMessage error={usage.error ?? messages.error} />
      {usage.isPending && <MetricsSkeleton />}
      {usage.data && !empty && (
        <>
          <Metrics usage={usage.data} />
          <Surface className="overflow-visible!">
            <UsageChart usage={usage.data} />
          </Surface>
          <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <ChannelHealth projectId={projectId} usage={usage.data} />
            <NeedsAttention projectId={projectId} usage={usage.data} />
          </div>
        </>
      )}
    </>
  );
}

function ChannelHealth({ projectId, usage }: { projectId: string; usage: Usage }) {
  return (
    <Surface>
      <h2 className="px-4 py-3 font-semibold">채널 상태</h2>
      {usage.channels.length === 0 ? (
        <EmptyState title="채널이 없습니다" />
      ) : (
        <table className="data-table border-t border-line">
          <thead>
            <tr>
              <th>채널</th>
              <th>성공률</th>
              <th>성공</th>
              <th>실패</th>
              <th>기간 내 마지막 발송</th>
            </tr>
          </thead>
          <tbody>
            {usage.channels.map((channel) => (
              <tr key={channel.channelId}>
                <td>
                  <Link
                    to="/projects/$projectId/channels"
                    params={{ projectId }}
                    className="flex items-center gap-2 font-medium hover:underline"
                  >
                    <ChannelIcon type={channel.type} className="size-4 text-muted" />
                    <span className="sr-only">{CHANNEL_NAMES[channel.type]}</span>
                    {channelLabel(channel.name)}
                    {!channel.enabled && <Badge>중지</Badge>}
                  </Link>
                </td>
                <td className="tabular-nums">{successRate(channel)}</td>
                <td className="tabular-nums">{channel.succeeded}</td>
                <td className={`tabular-nums ${channel.failed ? 'text-bad' : 'text-muted'}`}>
                  {channel.failed}
                </td>
                <td className="whitespace-nowrap text-muted">
                  {formatRelative(channel.lastAcceptedAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Surface>
  );
}

function NeedsAttention({ projectId, usage }: { projectId: string; usage: Usage }) {
  const failures = usage.recentFailures.length;
  const api = useApi();
  const client = useQueryClient();

  const retry = useMutation({
    mutationFn: (messageId: string) =>
      api(`${messagesPath(projectId)}/${messageId}/retry`, { method: 'POST' }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.messages(projectId) });

      return client.invalidateQueries({ queryKey: queryKeys.usage(projectId) });
    },
  });

  return (
    // 실패가 있을 때만 눈에 띄게 하고, 좁은 화면에서는 채널 상태보다 먼저 보여준다.
    <Surface className={failures > 0 ? 'border-bad/40! max-xl:order-first' : ''}>
      <h2 className="flex items-center gap-2 border-b border-line px-4 py-3 font-semibold">
        실패한 발송
        {failures > 0 && <Badge tone="red">{failures}건</Badge>}
      </h2>
      {retry.error && (
        <div className="p-3">
          <ErrorMessage error={retry.error} />
        </div>
      )}
      {usage.recentFailures.length === 0 ? (
        <EmptyState title="실패한 발송이 없습니다" />
      ) : (
        <ul className="divide-y divide-line">
          {usage.recentFailures.map((failure) => (
            <li key={failure.deliveryId} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <Link
                  to="/projects/$projectId/messages/$messageId"
                  params={{ projectId, messageId: failure.messageId }}
                  className="block truncate text-sm font-medium hover:underline"
                >
                  {failure.title}
                </Link>
                <p className="truncate text-xs text-muted">
                  {channelLabel(failure.channelName)} {formatRelative(failure.failedAt)}
                </p>
                <p className="truncate font-mono text-xs text-bad">{failure.errorCode}</p>
              </div>
              <Button
                variant="secondary"
                aria-label={`${failure.title} 재시도`}
                disabled={retry.isPending}
                onClick={() => retry.mutate(failure.messageId)}
              >
                재시도
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Surface>
  );
}

/** 보낸 메시지가 없는 프로젝트에는 지표 대신 다음에 할 일을 보여준다. */
function Onboarding({ projectId }: { projectId: string }) {
  const channels = useChannels(projectId);
  const apiKeys = useApiKeys(projectId);
  const steps = [
    {
      title: '채널 추가',
      description: 'Slack, Discord, Telegram, Email 중 하나를 연결합니다.',
      done: Boolean(channels.data?.data.length),
      to: '/projects/$projectId/channels',
    },
    {
      title: 'API Key 발급',
      description: '내 서버에서 보낼 때 필요합니다. 대시보드 발송에는 없어도 됩니다.',
      done: Boolean(apiKeys.data?.data.some((key) => !key.revokedAt)),
      to: '/projects/$projectId/api-keys',
    },
    {
      title: '첫 메시지 보내기',
      description: '보내고 나면 이 화면에 발송 지표가 나타납니다.',
      done: false,
      to: '/projects/$projectId/messages',
    },
  ] as const;

  return (
    <Surface>
      <h2 className="border-b border-line px-4 py-3 font-semibold">시작하기</h2>
      <ol className="divide-y divide-line">
        {steps.map((step, index) => (
          <li key={step.title} className="flex flex-wrap items-center gap-4 px-4 py-4">
            <span
              className={`grid size-7 place-items-center rounded-full border text-sm ${step.done ? 'border-ok text-ok' : 'border-line text-muted'}`}
            >
              {step.done ? '✓' : index + 1}
              {step.done && <span className="sr-only">완료</span>}
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-medium">{step.title}</p>
              <p className="text-sm text-muted">{step.description}</p>
            </div>
            <Link
              to={step.to}
              params={{ projectId }}
              className="rounded-md border border-line px-3 py-1.5 text-sm font-medium hover:bg-raised"
            >
              {step.title}
            </Link>
          </li>
        ))}
      </ol>
    </Surface>
  );
}
