import { Link, useParams } from '@tanstack/react-router';
import { SendMessage } from '../components/send-message';
import { StatusBadge } from '../components/status';
import { Button, Card, ErrorMessage } from '../components/ui';
import { channelLabel, formatDate } from '../lib/format';
import { useMessages } from '../lib/queries';

export function MessagesPage() {
  const { projectId } = useParams({ from: '/projects/$projectId/messages' });

  // 프로젝트를 바꾸면 선택한 채널과 입력이 따라오지 않도록 새로 만든다.
  return (
    <div key={projectId} className="space-y-4">
      <SendMessage projectId={projectId} />
      <History projectId={projectId} />
    </div>
  );
}

function History({ projectId }: { projectId: string }) {
  const messages = useMessages(projectId);
  const rows = messages.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <Card title="발송 이력">
      <ErrorMessage error={messages.error} />
      {messages.isPending && <p className="text-sm text-slate-500">불러오는 중...</p>}
      {messages.data && rows.length === 0 && (
        <p className="text-sm text-slate-500">아직 보낸 메시지가 없습니다.</p>
      )}
      <ul className="divide-y divide-slate-100">
        {rows.map((message) => (
          <li key={message.id} className="flex items-center gap-3 py-2 text-sm">
            <StatusBadge status={message.status} />
            <Link
              to="/projects/$projectId/messages/$messageId"
              params={{ projectId, messageId: message.id }}
              className="min-w-0 flex-1 truncate font-medium hover:underline"
            >
              {message.subject || message.body}
            </Link>
            <span className="truncate text-slate-500">
              {message.deliveries.map((d) => channelLabel(d.channel.name)).join(', ')}
            </span>
            <span className="whitespace-nowrap text-slate-400">
              {formatDate(message.createdAt)}
            </span>
          </li>
        ))}
      </ul>
      {messages.hasNextPage && (
        <Button
          variant="secondary"
          className="mt-2"
          disabled={messages.isFetchingNextPage}
          onClick={() => void messages.fetchNextPage()}
        >
          더 보기
        </Button>
      )}
    </Card>
  );
}
