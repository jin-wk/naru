import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { SendIcon } from '../components/icons';
import { SendMessage } from '../components/send-message';
import { MessageStatusBadge, RouteChips } from '../components/status';
import {
  Button,
  compactControlClass,
  controlClass,
  EmptyState,
  ErrorMessage,
  Loading,
  PageHeader,
  Segmented,
  Surface,
} from '../components/ui';
import { channelLabel, formatDate, formatRelative } from '../lib/format';
import { isScheduled, type MessageFilters, useChannels, useMessages } from '../lib/queries';
import type { Message } from '../lib/types';

export function MessagesPage() {
  const { projectId } = useParams({ from: '/projects/$projectId/messages' });

  // 프로젝트를 바꾸면 선택한 채널과 입력이 따라오지 않도록 새로 만든다.
  return <Messages key={projectId} projectId={projectId} />;
}

function Messages({ projectId }: { projectId: string }) {
  const [composing, setComposing] = useState(false);
  const [filters, setFilters] = useState<MessageFilters>({});
  const sendButton = (
    <Button onClick={() => setComposing(true)}>
      <SendIcon />
      메시지 보내기
    </Button>
  );

  return (
    <>
      <PageHeader
        title="메시지"
        description="보낸 메시지가 채널별로 어디까지 전달됐는지 확인합니다."
        action={sendButton}
      />
      <Filters projectId={projectId} filters={filters} onChange={setFilters} />
      <History projectId={projectId} filters={filters} emptyAction={sendButton} />
      <SendMessage projectId={projectId} open={composing} onClose={() => setComposing(false)} />
    </>
  );
}

const STATES = [
  { value: '', label: '전체' },
  { value: 'succeeded', label: '완료' },
  { value: 'failed', label: '실패' },
  { value: 'in_progress', label: '진행 중' },
  { value: 'scheduled', label: '예약' },
] as const;

function Filters({
  projectId,
  filters,
  onChange,
}: {
  projectId: string;
  filters: MessageFilters;
  onChange: (filters: MessageFilters) => void;
}) {
  const channels = useChannels(projectId);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Segmented
        label="상태"
        options={STATES}
        value={filters.state ?? ''}
        onChange={(state) => onChange({ ...filters, state: state || undefined })}
      />
      <select
        aria-label="채널"
        className={compactControlClass}
        value={filters.channelId ?? ''}
        onChange={(event) => onChange({ ...filters, channelId: event.target.value || undefined })}
      >
        <option value="">모든 채널</option>
        {channels.data?.data.map((channel) => (
          <option key={channel.id} value={channel.id}>
            {channelLabel(channel.name)}
          </option>
        ))}
      </select>
      <form
        className="flex min-w-56 flex-1 gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const q = String(new FormData(event.currentTarget).get('q')).trim();
          onChange({ ...filters, q: q || undefined });
        }}
      >
        <input
          type="search"
          name="q"
          aria-label="검색어"
          maxLength={200}
          placeholder="ID, 제목, 본문, 받는 사람"
          className={controlClass}
        />
        <Button type="submit" variant="secondary">
          검색
        </Button>
      </form>
    </div>
  );
}

function History({
  projectId,
  filters,
  emptyAction,
}: {
  projectId: string;
  filters: MessageFilters;
  emptyAction: React.ReactNode;
}) {
  // 대량 발송의 메시지는 '대량 발송' 탭에서 본다. 여기에 섞이면 한 건이 목록을 덮는다.
  const messages = useMessages(projectId, { ...filters, excludeBatch: 'true' });
  const filtered = Object.values(filters).some(Boolean);
  const rows = messages.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <>
      <ErrorMessage error={messages.error} />
      <Surface className="overflow-visible!">
        {messages.isPending && <Loading />}
        {messages.data && rows.length === 0 && filtered && (
          <EmptyState title="조건에 맞는 메시지가 없습니다" description="필터를 바꿔 보세요." />
        )}
        {messages.data && rows.length === 0 && !filtered && (
          <EmptyState
            title="아직 보낸 메시지가 없습니다"
            description="여기서 시험 발송하거나, API Key로 내 서버에서 보내 보세요."
            action={emptyAction}
          />
        )}
        {rows.length > 0 && (
          <table className="data-table sticky-head">
            <thead>
              <tr>
                <th>메시지</th>
                <th className="max-md:hidden">전달 경로</th>
                <th>상태</th>
                <th className="max-md:hidden">보낸 시각</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((message) => (
                <tr key={message.id} className="relative">
                  <td className={`w-full max-w-0 ${rowMark(message)}`}>
                    <Link
                      to="/projects/$projectId/messages/$messageId"
                      params={{ projectId, messageId: message.id }}
                      className="block truncate font-semibold outline-none after:absolute after:inset-0 hover:underline focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent"
                    >
                      {message.subject || message.body}
                    </Link>
                    {message.subject && (
                      <p className="truncate text-xs text-muted">{message.body}</p>
                    )}
                    {/* 좁은 화면에서는 경로와 시각을 제목 아래에 둔다 */}
                    <div className="mt-2 space-y-1.5 md:hidden">
                      <RouteChips deliveries={message.deliveries} />
                      <p className="text-xs text-muted">
                        <SentAt message={message} />
                      </p>
                    </div>
                  </td>
                  <td className="max-md:hidden">
                    <RouteChips deliveries={message.deliveries} />
                  </td>
                  <td>
                    <MessageStatusBadge message={message} />
                  </td>
                  <td
                    className="whitespace-nowrap text-muted max-md:hidden"
                    title={formatDate(message.scheduledAt ?? message.createdAt)}
                  >
                    <SentAt message={message} />
                  </td>
                </tr>
              ))}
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

/** 실패와 예약은 행 왼쪽 줄로 먼저 눈에 띄게 한다. 나머지는 표시하지 않는다. */
function rowMark(message: Message) {
  if (message.status === 'FAILED' || message.status === 'PARTIALLY_FAILED') {
    return 'shadow-[inset_3px_0_0_var(--color-bad)]';
  }

  if (isScheduled(message)) {
    return 'shadow-[inset_3px_0_0_var(--color-info)]';
  }

  return '';
}

/** 예약 중이면 보낼 시각까지 남은 시간을, 아니면 접수한 지 얼마나 됐는지를 보여준다. */
function SentAt({ message }: { message: Message }) {
  if (isScheduled(message)) {
    return (
      <>
        {formatRelative(message.scheduledAt)} 예정
        <span className="block text-xs">{formatDate(message.scheduledAt)}</span>
      </>
    );
  }

  return <>{formatRelative(message.createdAt)}</>;
}
