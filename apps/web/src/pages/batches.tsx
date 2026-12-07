import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { SendIcon } from '../components/icons';
import { SendBatch } from '../components/send-batch';
import { BatchProgress, BatchStatusBadge } from '../components/status';
import { Button, EmptyState, ErrorMessage, Loading, PageHeader, Surface } from '../components/ui';
import { channelLabel, formatDate, formatRelative } from '../lib/format';
import { useBatches, useChannels } from '../lib/queries';
import type { Batch } from '../lib/types';

export function BatchesPage() {
  const { projectId } = useParams({ from: '/projects/$projectId/batches' });

  return <Batches key={projectId} projectId={projectId} />;
}

function Batches({ projectId }: { projectId: string }) {
  const [composing, setComposing] = useState(false);
  const batches = useBatches(projectId);
  const channels = useChannels(projectId);
  const channelName = new Map(channels.data?.data.map((channel) => [channel.id, channel.name]));
  const rows = batches.data?.pages.flatMap((page) => page.data) ?? [];
  const sendButton = (
    <Button onClick={() => setComposing(true)}>
      <SendIcon />
      대량 발송
    </Button>
  );

  return (
    <>
      <PageHeader
        title="대량 발송"
        description="같은 내용을 한 채널의 여러 사람에게 보내고 진행 상황을 확인합니다."
        action={sendButton}
      />
      <ErrorMessage error={batches.error} />
      <Surface className="overflow-visible!">
        {batches.isPending && <Loading />}
        {batches.data && rows.length === 0 && (
          <EmptyState
            title="아직 대량 발송이 없습니다"
            description="받는 사람 목록을 붙여넣어 한 번에 보내 보세요. 한 번에 최대 1000명입니다."
            action={sendButton}
          />
        )}
        {rows.length > 0 && (
          <table className="data-table sticky-head">
            <thead>
              <tr>
                <th>대량 발송</th>
                <th className="max-md:hidden">채널</th>
                <th>진행</th>
                <th>상태</th>
                <th className="max-md:hidden">접수</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((batch) => (
                <tr key={batch.id} className="relative">
                  <td className={`w-full max-w-0 ${rowMark(batch)}`}>
                    <Link
                      to="/projects/$projectId/batches/$batchId"
                      params={{ projectId, batchId: batch.id }}
                      className="block truncate font-semibold outline-none after:absolute after:inset-0 hover:underline focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent"
                    >
                      {batch.title}
                    </Link>
                    <p className="text-xs text-muted">{batch.total.toLocaleString()}명</p>
                  </td>
                  <td className="whitespace-nowrap text-muted max-md:hidden">
                    {channelLabel(channelName.get(batch.channelId) ?? '삭제된 채널')}
                  </td>
                  <td>
                    <BatchProgress batch={batch} />
                  </td>
                  <td>
                    <BatchStatusBadge status={batch.status} />
                  </td>
                  <td
                    className="whitespace-nowrap text-muted max-md:hidden"
                    title={formatDate(batch.scheduledAt ?? batch.createdAt)}
                  >
                    {batch.status === 'SCHEDULED'
                      ? `${formatRelative(batch.scheduledAt)} 예정`
                      : formatRelative(batch.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Surface>
      {batches.hasNextPage && (
        <Button
          variant="secondary"
          disabled={batches.isFetchingNextPage}
          onClick={() => void batches.fetchNextPage()}
        >
          더 보기
        </Button>
      )}
      <SendBatch projectId={projectId} open={composing} onClose={() => setComposing(false)} />
    </>
  );
}

/** 실패가 있거나 예약 중인 줄을 왼쪽 띠로 먼저 눈에 띄게 한다. */
function rowMark(batch: Batch) {
  if (batch.messages.failed > 0) {
    return 'shadow-[inset_3px_0_0_var(--color-bad)]';
  }

  return batch.status === 'SCHEDULED' ? 'shadow-[inset_3px_0_0_var(--color-info)]' : '';
}
