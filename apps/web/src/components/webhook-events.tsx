import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useApi } from '../lib/api';
import { REASONS } from '../lib/campaign';
import { formatDate } from '../lib/format';
import { queryKeys, useWebhookEvents } from '../lib/queries';
import type { WebhookEndpoint, WebhookEvent } from '../lib/types';
import { AdminOnly } from './admin-only';
import { CHANNEL_NAMES } from './icons';
import { StatusBadge } from './status';
import { Badge, Button, EmptyState, ErrorMessage, Loading, Modal } from './ui';
import { EVENT_LABELS } from './webhook-form';

/** 응답 코드가 없는 실패의 이유. 응답이 있으면 코드를 그대로 보여준다. */
const ERRORS: Record<string, string> = {
  TIMEOUT: '시간 안에 응답이 없었습니다.',
  NETWORK_ERROR: '서버에 연결하지 못했습니다.',
  DNS_FAILED: '도메인을 찾지 못했습니다.',
  BLOCKED_ADDRESS: '허용되지 않는 주소라서 보내지 않았습니다.',
  ENDPOINT_DISABLED: '삭제되었거나 중지된 Webhook이라서 보내지 않았습니다.',
};

const linkClass = 'text-xs font-medium text-muted underline underline-offset-2 hover:text-ink';

/** 제목의 '발송 성공'과 헷갈리지 않게, 여기의 상태는 Webhook '전달'로 쓴다. */
function EventStatus({ status }: { status: WebhookEvent['status'] }) {
  if (status === 'FAILED') {
    return <Badge tone="red">전달 실패</Badge>;
  }

  if (status === 'SENDING') {
    return <Badge tone="blue">전달 중</Badge>;
  }

  return <StatusBadge status={status} />;
}

export function WebhookEventsPanel({
  endpoint,
  onClose,
}: {
  endpoint: WebhookEndpoint;
  onClose: () => void;
}) {
  const api = useApi();
  const client = useQueryClient();
  const events = useWebhookEvents(endpoint.id);
  const items = events.data?.pages.flatMap((page) => page.data) ?? [];

  const redeliver = useMutation({
    mutationFn: (eventId: string) =>
      api<WebhookEvent>(`/v1/webhooks/events/${eventId}/redeliver`, { method: 'POST' }),
    // 다른 곳에서 먼저 재전송해 거절된 경우에도 최신 상태를 다시 읽는다.
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.webhookEvents(endpoint.id) }),
  });

  return (
    <Modal size="lg" title="전달 이력" onClose={onClose}>
      <p className="break-all font-mono text-xs text-muted">{endpoint.url}</p>
      <ErrorMessage error={events.error ?? redeliver.error} />

      {events.isPending && <Loading />}
      {events.data && items.length === 0 && (
        <EmptyState
          title="아직 보낸 이벤트가 없습니다"
          description="Webhook을 등록한 뒤에 끝난 발송부터 알려줍니다."
        />
      )}

      <ul className="divide-y divide-line">
        {items.map((event) => (
          <li key={event.id} className="space-y-1.5 py-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <p className="font-semibold">
                {event.eventType === 'campaign.failed'
                  ? event.payload.campaignName
                  : CHANNEL_NAMES[event.payload.channelType]}{' '}
                {EVENT_LABELS[event.eventType]} 알림
              </p>
              <EventStatus status={event.status} />
            </div>
            {event.eventType === 'campaign.failed' && event.payload.reason && (
              <p className="text-xs">{REASONS[event.payload.reason] ?? event.payload.reason}</p>
            )}
            <p className="text-xs text-muted">
              {formatDate(event.createdAt)}, {event.attemptCount}회 시도
              {event.lastStatusCode !== null && `, 응답 ${event.lastStatusCode}`}
            </p>
            {event.lastError && event.lastStatusCode === null && (
              <p className="break-words text-xs text-bad">
                {ERRORS[event.lastError] ?? event.lastError}
              </p>
            )}
            {event.nextAttemptAt && (
              <p className="text-xs text-muted">다음 시도 {formatDate(event.nextAttemptAt)}</p>
            )}
            <div className="flex items-center justify-between gap-3">
              {event.eventType === 'campaign.failed' ? (
                <Link
                  to="/projects/$projectId/campaigns/$campaignId"
                  params={{ projectId: endpoint.projectId, campaignId: event.payload.campaignId }}
                  className={linkClass}
                >
                  캠페인 보기
                </Link>
              ) : (
                <Link
                  to="/projects/$projectId/messages/$messageId"
                  params={{ projectId: endpoint.projectId, messageId: event.payload.messageId }}
                  className={linkClass}
                >
                  메시지 보기
                </Link>
              )}
              {event.status === 'FAILED' && (
                <AdminOnly>
                  <Button
                    variant="secondary"
                    disabled={redeliver.isPending}
                    onClick={() => redeliver.mutate(event.id)}
                  >
                    재전송
                  </Button>
                </AdminOnly>
              )}
            </div>
          </li>
        ))}
      </ul>

      {events.hasNextPage && (
        <Button
          variant="secondary"
          disabled={events.isFetchingNextPage}
          onClick={() => void events.fetchNextPage()}
        >
          더 보기
        </Button>
      )}
    </Modal>
  );
}
