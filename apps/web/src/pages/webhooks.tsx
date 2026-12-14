import type { WebhookEventType } from '@naru/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { AdminOnly } from '../components/admin-only';
import { PlusIcon } from '../components/icons';
import { SecretReveal } from '../components/secret-reveal';
import {
  Button,
  EmptyState,
  ErrorMessage,
  Modal,
  PageHeader,
  QueryState,
  Surface,
} from '../components/ui';
import { WebhookEventsPanel } from '../components/webhook-events';
import { EVENT_LABELS, WebhookForm } from '../components/webhook-form';
import { WebhookVerify } from '../components/webhook-verify';
import { useApi } from '../lib/api';
import { formatDate } from '../lib/format';
import { queryKeys, useWebhooks } from '../lib/queries';
import type { WebhookEndpoint } from '../lib/types';

export function WebhooksPage() {
  const { projectId } = useParams({ from: '/projects/$projectId/webhooks' });

  // 프로젝트를 바꾸면 방금 발급한 secret 표시가 따라오지 않도록 새로 만든다.
  return <Webhooks key={projectId} projectId={projectId} />;
}

function Webhooks({ projectId }: { projectId: string }) {
  const api = useApi();
  const client = useQueryClient();
  const webhooks = useWebhooks(projectId);
  const [creating, setCreating] = useState(false);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const viewing = webhooks.data?.data.find((endpoint) => endpoint.id === viewingId);
  const [editing, setEditing] = useState<WebhookEndpoint | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.webhooks(projectId) });

  const create = useMutation({
    mutationFn: (input: { url: string; events: WebhookEventType[] }) =>
      api<WebhookEndpoint & { secret: string }>('/v1/webhooks', {
        method: 'POST',
        body: { projectId, ...input },
      }),
    // secret은 이 화면을 벗어나면 다시 볼 수 없으므로 캐시에 남기지 않는다.
    gcTime: 0,
    onSuccess: async () => {
      setCreating(false);
      await refresh();
    },
  });

  const update = useMutation({
    mutationFn: ({ id, ...input }: { id: string; url: string; events: WebhookEventType[] }) =>
      api<WebhookEndpoint>(`/v1/webhooks/${id}`, { method: 'PATCH', body: input }),
    onSuccess: async () => {
      setEditing(null);
      await refresh();
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/v1/webhooks/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });

  const addButton = (
    <AdminOnly>
      <Button
        onClick={() => {
          create.reset();
          setCreating(true);
        }}
      >
        <PlusIcon />
        Webhook 추가
      </Button>
    </AdminOnly>
  );

  return (
    <>
      <PageHeader
        title="Webhook"
        description="발송 결과를 내 서버로 받습니다. 채널에 넣는 Webhook URL과는 반대 방향입니다."
        action={addButton}
      />

      {create.data && (
        <SecretReveal
          message="서명 secret은 지금만 볼 수 있습니다. 안전한 곳에 복사해 두세요."
          value={create.data.secret}
          onClose={() => create.reset()}
        />
      )}
      <ErrorMessage error={remove.error} />

      <Surface>
        <QueryState
          query={webhooks}
          empty={
            <EmptyState
              title="아직 Webhook이 없습니다"
              description="주소를 등록하면 발송이 끝날 때마다 결과를 보내드립니다."
              action={addButton}
            />
          }
        >
          <table className="data-table">
            <thead>
              <tr>
                <th>받을 주소</th>
                <th>알려줄 결과</th>
                <th>등록</th>
                <th>
                  <span className="sr-only">작업</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {webhooks.data?.data.map((endpoint) => (
                <tr key={endpoint.id}>
                  <td className="w-full min-w-56 max-w-0">
                    <p className="truncate font-mono text-xs" title={endpoint.url}>
                      {endpoint.url}
                    </p>
                  </td>
                  <td className="whitespace-nowrap">
                    {endpoint.events.map((type) => EVENT_LABELS[type]).join(', ')}
                  </td>
                  <td className="whitespace-nowrap text-muted">{formatDate(endpoint.createdAt)}</td>
                  <td className="whitespace-nowrap text-right">
                    <Button variant="ghost" onClick={() => setViewingId(endpoint.id)}>
                      전달 이력
                    </Button>
                    <AdminOnly>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          update.reset();
                          setEditing(endpoint);
                        }}
                      >
                        수정
                      </Button>
                    </AdminOnly>
                    <AdminOnly>
                      <Button
                        variant="danger"
                        disabled={remove.isPending}
                        onClick={() => {
                          if (
                            window.confirm(
                              `${endpoint.url}\n\n삭제할까요? 대기 중인 이벤트는 보내지 않고, 이 화면에서 이력을 볼 수 없게 됩니다.`,
                            )
                          ) {
                            remove.mutate(endpoint.id);
                          }
                        }}
                      >
                        삭제
                      </Button>
                    </AdminOnly>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </QueryState>
      </Surface>

      <WebhookVerify />

      {creating && (
        <Modal title="Webhook 추가" onClose={() => setCreating(false)}>
          <WebhookForm pending={create.isPending} error={create.error} onSubmit={create.mutate} />
        </Modal>
      )}
      {editing && (
        <Modal title="Webhook 수정" onClose={() => setEditing(null)}>
          <p className="text-sm text-muted">
            서명 secret은 바뀌지 않습니다. 아직 보내지 못한 이벤트는 새 주소로 전달합니다.
          </p>
          <WebhookForm
            initial={editing}
            pending={update.isPending}
            error={update.error}
            onSubmit={(input) => update.mutate({ id: editing.id, ...input })}
          />
        </Modal>
      )}
      {viewing && <WebhookEventsPanel endpoint={viewing} onClose={() => setViewingId(null)} />}
    </>
  );
}
