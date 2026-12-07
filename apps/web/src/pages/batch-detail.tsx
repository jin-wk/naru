import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { BatchProgress, BatchStatusBadge, MessageStatusBadge } from '../components/status';
import {
  Button,
  EmptyState,
  ErrorMessage,
  Loading,
  PageHeader,
  Panel,
  Segmented,
  Surface,
} from '../components/ui';
import { useApi } from '../lib/api';
import { formatDate, formatRelative } from '../lib/format';
import { batchesPath, queryKeys, useBatch, useChannels, useMessages } from '../lib/queries';
import type { Batch } from '../lib/types';

export function BatchDetailPage() {
  const { projectId, batchId } = useParams({ from: '/projects/$projectId/batches/$batchId' });

  return <BatchDetail key={batchId} projectId={projectId} batchId={batchId} />;
}

function BatchDetail({ projectId, batchId }: { projectId: string; batchId: string }) {
  const api = useApi();
  const client = useQueryClient();
  const batch = useBatch(projectId, batchId);
  const channels = useChannels(projectId);
  const [confirming, setConfirming] = useState(false);

  const cancel = useMutation({
    mutationFn: () => api<Batch>(`${batchesPath(projectId)}/${batchId}/cancel`, { method: 'POST' }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: queryKeys.batches(projectId) });
      void client.invalidateQueries({ queryKey: queryKeys.quota });
    },
  });

  if (batch.isPending) {
    return <Loading />;
  }

  if (batch.error || !batch.data) {
    return <ErrorMessage error={batch.error} />;
  }

  const data = batch.data;
  const channel = channels.data?.data.find((item) => item.id === data.channelId);
  const scheduled = data.status === 'SCHEDULED';

  return (
    <>
      <PageHeader
        title={data.title}
        description={`${data.total.toLocaleString()}명 · ${channel?.name ?? '삭제된 채널'} · ${
          scheduled
            ? `${formatDate(data.scheduledAt)}에 보냅니다`
            : `${formatRelative(data.createdAt)} 접수`
        }`}
        action={
          <div className="flex items-center gap-3">
            <BatchStatusBadge status={data.status} />
            {scheduled && (
              <Button variant="secondary" onClick={() => setConfirming(true)}>
                예약 취소
              </Button>
            )}
          </div>
        }
      />
      <ErrorMessage error={cancel.error} />
      <Surface className="space-y-3 p-4">
        <BatchProgress batch={data} />
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <Stat label="성공" value={data.messages.completed} />
          <Stat label="실패" value={data.messages.failed} bad />
          <Stat label="진행 중" value={data.messages.pending} />
          <Stat
            label={data.status === 'CANCELED' ? '보내지 않음' : '아직 만들지 않음'}
            value={data.total - data.expanded}
          />
        </dl>
        {data.status === 'EXPANDING' && (
          <p className="text-xs text-muted">
            받는 사람별 메시지를 만드는 중입니다. 만든 것부터 순서대로 보냅니다.
          </p>
        )}
      </Surface>
      <Recipients projectId={projectId} batch={data} />
      <Panel title="예약 취소" open={confirming} onClose={() => setConfirming(false)}>
        <p className="text-sm">
          {data.total.toLocaleString()}명 모두에게 보내지 않습니다. 취소하면 되돌릴 수 없고, 접수한
          발송량은 이번 달 사용량에서 빠집니다.
        </p>
        <div className="flex gap-2">
          <Button
            disabled={cancel.isPending}
            onClick={() => cancel.mutate(undefined, { onSettled: () => setConfirming(false) })}
          >
            예약 취소하기
          </Button>
          <Button variant="secondary" onClick={() => setConfirming(false)}>
            닫기
          </Button>
        </div>
      </Panel>
    </>
  );
}

function Stat({ label, value, bad = false }: { label: string; value: number; bad?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`text-lg font-semibold tabular-nums ${bad && value > 0 ? 'text-bad' : ''}`}>
        {value.toLocaleString()}
      </dd>
    </div>
  );
}

const STATES = [
  { value: '', label: '전체' },
  { value: 'succeeded', label: '성공' },
  { value: 'failed', label: '실패' },
  { value: 'in_progress', label: '진행 중' },
] as const;

/** 받는 사람별 결과. 실패한 사람만 골라 메시지에서 재시도할 수 있다. */
function Recipients({ projectId, batch }: { projectId: string; batch: Batch }) {
  const batchId = batch.id;
  const [state, setState] = useState<'' | 'succeeded' | 'failed' | 'in_progress'>('');
  const messages = useMessages(projectId, { batchId, state: state || undefined });
  const rows = messages.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <>
      <Segmented label="상태" options={STATES} value={state} onChange={setState} />
      <ErrorMessage error={messages.error} />
      <Surface className="overflow-visible!">
        {messages.isPending && <Loading />}
        {messages.data && rows.length === 0 && <EmptyState title="해당하는 받는 사람이 없습니다" />}
        {rows.length > 0 && (
          <table className="data-table sticky-head">
            <thead>
              <tr>
                <th>받는 사람</th>
                <th>상태</th>
                <th className="max-md:hidden">오류</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((message) => {
                const delivery = message.deliveries[0];

                return (
                  <tr key={message.id} className="relative">
                    <td className="w-full max-w-0">
                      <Link
                        to="/projects/$projectId/messages/$messageId"
                        params={{ projectId, messageId: message.id }}
                        className="block truncate font-medium outline-none after:absolute after:inset-0 hover:underline focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent"
                      >
                        {delivery?.recipient || message.body}
                      </Link>
                      <p className="truncate text-xs text-muted">{message.body}</p>
                    </td>
                    <td>
                      <MessageStatusBadge message={message} />
                    </td>
                    <td className="font-mono text-xs text-bad max-md:hidden">
                      {delivery?.lastErrorCode}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Surface>
      {messages.hasNextPage && (
        <Button
          variant="secondary"
          disabled={messages.isFetchingNextPage}
          onClick={() => void messages.fetchNextPage()}
        >
          더 보기
        </Button>
      )}
    </>
  );
}
