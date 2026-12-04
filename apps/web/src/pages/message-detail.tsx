import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { StatusBadge } from '../components/status';
import { Button, Card, ErrorMessage } from '../components/ui';
import { useApi } from '../lib/api';
import { channelLabel, formatDate, formatTime } from '../lib/format';
import { messagesPath, queryKeys, useMessage } from '../lib/queries';
import type { MessageDetail } from '../lib/types';

export function MessageDetailPage() {
  const { projectId, messageId } = useParams({ from: '/projects/$projectId/messages/$messageId' });

  return <Detail key={messageId} projectId={projectId} messageId={messageId} />;
}

function Detail({ projectId, messageId }: { projectId: string; messageId: string }) {
  const api = useApi();
  const client = useQueryClient();
  const message = useMessage(projectId, messageId);

  const retry = useMutation({
    mutationFn: () =>
      api<MessageDetail>(`${messagesPath(projectId)}/${messageId}/retry`, { method: 'POST' }),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.messages(projectId) }),
  });

  if (message.error) {
    return <ErrorMessage error={message.error} />;
  }

  if (!message.data) {
    return <p className="text-sm text-slate-500">불러오는 중...</p>;
  }

  const { data } = message;
  const hasFailure = data.deliveries.some((delivery) => delivery.status === 'FAILED');

  return (
    <>
      <Link to="/projects/$projectId/messages" params={{ projectId }} className="text-sm underline">
        목록으로
      </Link>

      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge status={data.status} />
          <span className="font-mono text-xs text-slate-400">{data.id}</span>
          <span className="text-sm text-slate-500">{formatDate(data.createdAt)}</span>
          {hasFailure && (
            <Button className="ml-auto" disabled={retry.isPending} onClick={() => retry.mutate()}>
              실패한 발송 재시도
            </Button>
          )}
        </div>
        <ErrorMessage error={retry.error} />
        {data.subject && <h2 className="mt-3 font-semibold">{data.subject}</h2>}
        <p className="mt-2 whitespace-pre-wrap break-words text-sm">{data.body}</p>
        {data.metadata && (
          <pre className="mt-2 overflow-x-auto rounded bg-slate-50 p-2 text-xs">
            {JSON.stringify(data.metadata, null, 2)}
          </pre>
        )}
      </Card>

      {data.deliveries.map((delivery) => (
        <Card key={delivery.id}>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <StatusBadge status={delivery.status} />
            <span className="font-semibold">{channelLabel(delivery.channel.name)}</span>
            <span className="text-slate-400">{delivery.channel.type}</span>
            {delivery.recipient && <span>{delivery.recipient}</span>}
            <span className="ml-auto text-slate-500">시도 {delivery.attemptCount}회</span>
          </div>
          {delivery.lastErrorCode && (
            <p className="mt-1 text-sm text-red-700">{delivery.lastErrorCode}</p>
          )}
          {delivery.status === 'RETRY_WAIT' && delivery.nextAttemptAt && (
            <p className="mt-1 text-sm text-slate-500">
              다음 시도 {formatTime(delivery.nextAttemptAt)}
            </p>
          )}
          <ol className="mt-3 space-y-2 border-l-2 border-slate-200 pl-4">
            {delivery.attempts.map((attempt) => (
              <li key={attempt.attemptNumber} className="text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">#{attempt.attemptNumber}</span>
                  <StatusBadge status={attempt.status} />
                  <span className="text-slate-500">{formatTime(attempt.startedAt)}</span>
                  {attempt.durationMs !== null && (
                    <span className="text-slate-400">{attempt.durationMs}ms</span>
                  )}
                </div>
                {attempt.errorCode && (
                  <p className="break-words text-slate-600">
                    {attempt.errorCode}
                    {attempt.errorMessage && ` · ${attempt.errorMessage}`}
                  </p>
                )}
              </li>
            ))}
          </ol>
          {delivery.attempts.length === 0 && (
            <p className="text-sm text-slate-500">아직 발송을 시도하지 않았습니다.</p>
          )}
        </Card>
      ))}
    </>
  );
}
