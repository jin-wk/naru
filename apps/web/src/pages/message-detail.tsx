import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { BackIcon, CHANNEL_NAMES, ChannelIcon } from '../components/icons';
import { MessageStatusBadge, StatusBadge, statusStyle } from '../components/status';
import { Button, ErrorMessage, Loading, PageHeader, Panel, Surface } from '../components/ui';
import { useApi } from '../lib/api';
import { channelLabel, formatDate, formatTime } from '../lib/format';
import { isScheduled, messagesPath, queryKeys, useMessage } from '../lib/queries';
import type { MessageDetail } from '../lib/types';

export function MessageDetailPage() {
  const { projectId, messageId } = useParams({ from: '/projects/$projectId/messages/$messageId' });

  return <Detail key={messageId} projectId={projectId} messageId={messageId} />;
}

function Detail({ projectId, messageId }: { projectId: string; messageId: string }) {
  const api = useApi();
  const client = useQueryClient();
  const message = useMessage(projectId, messageId);
  const [confirming, setConfirming] = useState(false);

  const refresh = () => {
    void client.invalidateQueries({ queryKey: queryKeys.usage(projectId) });

    return client.invalidateQueries({ queryKey: queryKeys.messages(projectId) });
  };

  const cancel = useMutation({
    mutationFn: () =>
      api<MessageDetail>(`${messagesPath(projectId)}/${messageId}/cancel`, { method: 'POST' }),
    // 그 사이 예약 시각이 지나 거절돼도 최신 상태를 보여준다.
    onSettled: refresh,
  });

  const retry = useMutation({
    mutationFn: () =>
      api<MessageDetail>(`${messagesPath(projectId)}/${messageId}/retry`, { method: 'POST' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.usage(projectId) });

      return client.invalidateQueries({ queryKey: queryKeys.messages(projectId) });
    },
  });

  if (message.error) {
    return <ErrorMessage error={message.error} />;
  }

  if (!message.data) {
    return (
      <Surface>
        <Loading />
      </Surface>
    );
  }

  const { data } = message;
  const hasFailure = data.deliveries.some((delivery) => delivery.status === 'FAILED');
  const scheduled = isScheduled(data);
  const accepted = `${formatDate(data.createdAt)}에 접수했습니다.`;

  return (
    <>
      <Link
        to="/projects/$projectId/messages"
        params={{ projectId }}
        className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-ink"
      >
        <BackIcon />
        메시지 목록
      </Link>

      <PageHeader
        title="메시지 상세"
        description={
          scheduled ? `${formatDate(data.scheduledAt)}에 보냅니다. ${accepted}` : accepted
        }
        action={
          scheduled ? (
            <Button
              variant="secondary"
              disabled={cancel.isPending}
              onClick={() => setConfirming(true)}
            >
              예약 취소
            </Button>
          ) : (
            hasFailure && (
              <Button disabled={retry.isPending} onClick={() => retry.mutate()}>
                실패한 발송 재시도
              </Button>
            )
          )
        }
      />
      <ErrorMessage error={retry.error ?? cancel.error} />

      <Panel title="예약 취소" open={confirming} onClose={() => setConfirming(false)}>
        <p className="text-sm">
          {formatDate(data.scheduledAt)}에 보내기로 한 메시지를 취소합니다. 취소한 메시지는 다시
          예약할 수 없습니다.
        </p>
        <Surface className="space-y-1 p-4">
          {data.subject && <p className="break-words font-semibold">{data.subject}</p>}
          <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-muted">
            {data.body}
          </p>
          <p className="pt-1 text-xs text-muted">
            {data.deliveries.map((delivery) => channelLabel(delivery.channel.name)).join(', ')}
          </p>
        </Surface>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="danger"
            className="border border-bad/40"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate(undefined, { onSettled: () => setConfirming(false) })}
          >
            예약 취소하기
          </Button>
          <Button variant="secondary" onClick={() => setConfirming(false)}>
            돌아가기
          </Button>
        </div>
      </Panel>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Surface className="space-y-4 p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">내용</h2>
            <MessageStatusBadge message={data} />
          </div>
          {data.subject && <p className="break-words text-lg font-semibold">{data.subject}</p>}
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{data.body}</p>
          {data.metadata && (
            <pre className="overflow-x-auto rounded-md bg-canvas p-3 text-xs">
              {JSON.stringify(data.metadata, null, 2)}
            </pre>
          )}
          <dl className="border-t border-line pt-3 text-xs text-muted">
            <dt className="sr-only">메시지 ID</dt>
            <dd className="break-all font-mono">{data.id}</dd>
          </dl>
        </Surface>

        <section aria-label="전달 경로">
          <h2 className="mb-2 font-semibold">전달 경로</h2>
          <ol className="route">
            {data.deliveries.map((delivery) => (
              <li key={delivery.id}>
                <DeliveryLane delivery={delivery} scheduled={scheduled} />
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}

function DeliveryLane({
  delivery,
  scheduled,
}: {
  delivery: MessageDetail['deliveries'][number];
  scheduled: boolean;
}) {
  return (
    <Surface className="p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className={`grid size-9 place-items-center rounded-lg border ${statusStyle(delivery.status)}`}
        >
          <ChannelIcon type={delivery.channel.type} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{channelLabel(delivery.channel.name)}</p>
          <p className="truncate text-xs text-muted">
            {CHANNEL_NAMES[delivery.channel.type]} {delivery.recipient}
          </p>
        </div>
        <div className="text-right">
          <StatusBadge status={delivery.status} />
          <p className="mt-1 text-xs text-muted">시도 {delivery.attemptCount}회</p>
        </div>
      </div>

      {delivery.lastErrorCode && (
        <p className="mt-3 break-all font-mono text-xs text-bad">{delivery.lastErrorCode}</p>
      )}
      {delivery.status === 'RETRY_WAIT' && delivery.nextAttemptAt && (
        <p className="mt-2 text-sm text-warn">
          다음 시도는 {formatTime(delivery.nextAttemptAt)}입니다.
        </p>
      )}

      {delivery.attempts.length === 0 ? (
        <p className="mt-3 text-sm text-muted">
          {scheduled ? '예약 시각이 되면 보냅니다.' : '아직 발송을 시도하지 않았습니다.'}
        </p>
      ) : (
        // 시도는 순서가 있는 이력이라 번호를 붙인다.
        <ol className="mt-3 divide-y divide-line border-t border-line">
          {delivery.attempts.map((attempt) => (
            <li key={attempt.attemptNumber} className="py-2.5 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-7 font-semibold tabular-nums">#{attempt.attemptNumber}</span>
                <StatusBadge status={attempt.status} />
                <span className="ml-auto tabular-nums text-muted">
                  {formatTime(attempt.startedAt)}
                </span>
                <span className="w-16 text-right tabular-nums text-muted">
                  {attempt.durationMs === null ? '' : `${attempt.durationMs}ms`}
                </span>
              </div>
              {attempt.errorCode && (
                <div className="mt-1 space-y-0.5 break-words pl-9 text-xs text-muted">
                  <p className="font-mono">{attempt.errorCode}</p>
                  {attempt.errorMessage && <p>{attempt.errorMessage}</p>}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </Surface>
  );
}
