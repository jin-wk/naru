import type { ChannelType, UpdateChannelInput } from '@naru/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { AdminOnly } from '../components/admin-only';
import {
  ConfigFields,
  CredentialFields,
  currentMode,
  defaultMode,
  readChannelSettings,
  useCredentialMode,
} from '../components/channel-fields';
import { CHANNEL_NAMES, ChannelIcon, PlusIcon } from '../components/icons';
import { Select } from '../components/select';
import {
  Badge,
  Button,
  EmptyState,
  ErrorMessage,
  Field,
  FormActions,
  Modal,
  PageHeader,
  QueryState,
  Surface,
  TextField,
} from '../components/ui';
import { useApi } from '../lib/api';
import { formatRelative, successRate } from '../lib/format';
import { queryKeys, useChannels, useUsage } from '../lib/queries';
import type { Channel } from '../lib/types';

const TYPES: ChannelType[] = ['SLACK', 'DISCORD', 'TELEGRAM', 'EMAIL'];

export function ChannelsPage() {
  const { projectId } = useParams({ from: '/projects/$projectId/channels' });

  return <Channels key={projectId} projectId={projectId} />;
}

function useRefreshChannels(projectId: string) {
  const client = useQueryClient();

  return () => client.invalidateQueries({ queryKey: queryKeys.channels(projectId) });
}

function Channels({ projectId }: { projectId: string }) {
  const api = useApi();
  const channels = useChannels(projectId);
  const usage = useUsage(projectId, '7d');
  const health = new Map(usage.data?.channels.map((item) => [item.channelId, item]));
  const refresh = useRefreshChannels(projectId);
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = channels.data?.data.find((channel) => channel.id === editingId);
  const [creating, setCreating] = useState(false);
  const newButton = (
    <AdminOnly>
      <Button onClick={() => setCreating(true)}>
        <PlusIcon />
        채널 추가
      </Button>
    </AdminOnly>
  );

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: Channel) =>
      api(`/v1/channels/${id}`, { method: 'PATCH', body: { enabled: !enabled } }),
    onSuccess: refresh,
  });

  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/v1/channels/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });

  return (
    <>
      <PageHeader
        title="채널"
        description="메시지를 내보낼 목적지입니다. 자격 증명은 암호화해 저장하고 다시 보여주지 않습니다."
        action={newButton}
      />

      <ErrorMessage error={toggle.error ?? remove.error} />
      <Surface>
        <QueryState
          query={channels}
          empty={
            <EmptyState
              title="아직 채널이 없습니다"
              description="Slack, Discord, Telegram, Email 중 하나를 연결하면 메시지를 보낼 수 있습니다."
              action={newButton}
            />
          }
        >
          <table className="data-table">
            <thead>
              <tr>
                <th>채널</th>
                <th>상태</th>
                <th>최대 시도</th>
                <th>7일 성공률</th>
                <th>7일 내 마지막 발송</th>
                <th>
                  <span className="sr-only">작업</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {channels.data?.data.map((channel) => (
                <tr key={channel.id}>
                  <td>
                    <div className="flex items-center gap-3">
                      <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-raised text-ink">
                        <ChannelIcon type={channel.type} />
                      </span>
                      <div>
                        <p className="font-semibold">{channel.name}</p>
                        <p className="text-xs text-muted">
                          {CHANNEL_NAMES[channel.type]}{' '}
                          <span className="ml-1 font-mono">{channel.id}</span>
                        </p>
                      </div>
                    </div>
                  </td>
                  <td>
                    {channel.enabled ? <Badge tone="green">사용</Badge> : <Badge>중지</Badge>}
                  </td>
                  <td className="tabular-nums">{channel.maxAttempts}회</td>
                  <td className="tabular-nums">
                    {successRate(health.get(channel.id) ?? { succeeded: 0, failed: 0 })}
                    {Boolean(health.get(channel.id)?.failed) && (
                      <span className="ml-2 text-xs text-bad">
                        실패 {health.get(channel.id)?.failed}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-muted">
                    {formatRelative(health.get(channel.id)?.lastAcceptedAt ?? null)}
                  </td>
                  <td className="whitespace-nowrap text-right">
                    <AdminOnly>
                      <Button variant="ghost" onClick={() => setEditingId(channel.id)}>
                        수정
                      </Button>
                    </AdminOnly>
                    <AdminOnly>
                      <Button
                        variant="ghost"
                        disabled={toggle.isPending}
                        onClick={() => toggle.mutate(channel)}
                      >
                        {channel.enabled ? '중지' : '사용'}
                      </Button>
                    </AdminOnly>
                    <AdminOnly>
                      <Button
                        variant="danger"
                        disabled={remove.isPending}
                        onClick={() => {
                          const question = `"${channel.name}" 채널을 삭제할까요? 대기 중인 발송은 실패 처리됩니다.`;

                          if (window.confirm(question)) {
                            remove.mutate(channel.id);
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

      {creating && <CreateChannel projectId={projectId} onClose={() => setCreating(false)} />}
      {editing && (
        <EditChannel key={editing.id} channel={editing} onClose={() => setEditingId(null)} />
      )}
    </>
  );
}

// 패널을 닫으면 폼이 사라지므로 입력하던 자격 증명도 남지 않는다.
function CreateChannel({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const api = useApi();
  const refresh = useRefreshChannels(projectId);
  const [type, setType] = useState<ChannelType>('SLACK');
  const [mode, setMode] = useCredentialMode();

  const create = useMutation({
    mutationFn: (body: object) => api('/v1/channels', { method: 'POST', body }),
    gcTime: 0,
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });

  return (
    <Modal height="medium" title="채널 추가" onClose={onClose}>
      <form
        key={type}
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);

          create.mutate({
            projectId,
            type,
            name: String(data.get('name')),
            ...readChannelSettings(data),
          });
        }}
      >
        <Field label="타입">
          <Select
            value={type}
            onChange={(next) => {
              setType(next as ChannelType);
              setMode(defaultMode(next as ChannelType));
              create.reset();
            }}
            options={TYPES.map((value) => ({ value, label: CHANNEL_NAMES[value] }))}
          />
        </Field>
        <TextField label="이름" name="name" required maxLength={100} />
        <CredentialFields type={type} mode={mode} onModeChange={setMode} />
        <ConfigFields type={type} mode={mode} />
        <FormActions>
          <ErrorMessage error={create.error} />
          <Button type="submit" disabled={create.isPending}>
            채널 추가
          </Button>
        </FormActions>
      </form>
    </Modal>
  );
}

function EditChannel({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const api = useApi();
  const refresh = useRefreshChannels(channel.projectId);
  const savedMode = currentMode(channel);
  const [replace, setReplace] = useState(false);
  const [mode, setMode] = useCredentialMode(savedMode);
  // 자격 증명을 바꾸지 않으면 연결 방식은 지금 것을 따른다.
  const shownMode = replace ? mode : savedMode;
  const hasConfig = channel.type === 'EMAIL' || channel.type === 'TELEGRAM' || shownMode === 'bot';

  const update = useMutation({
    mutationFn: (body: UpdateChannelInput) =>
      api(`/v1/channels/${channel.id}`, { method: 'PATCH', body }),
    gcTime: 0,
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });

  return (
    <Modal height="medium" title={`${channel.name} 수정`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const settings = readChannelSettings(data);

          update.mutate({
            name: String(data.get('name')),
            maxAttempts: Number(data.get('maxAttempts')),
            ...(replace || hasConfig ? { config: settings.config } : {}),
            ...(replace ? { credentials: settings.credentials } : {}),
          });
        }}
      >
        <TextField label="이름" name="name" required maxLength={100} defaultValue={channel.name} />
        <TextField
          label="최대 시도 횟수 (1-10)"
          name="maxAttempts"
          type="number"
          min={1}
          max={10}
          required
          defaultValue={channel.maxAttempts}
        />
        <ConfigFields type={channel.type} mode={shownMode} config={channel.config} />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={replace}
            onChange={(event) => setReplace(event.target.checked)}
          />
          자격 증명 교체 (저장된 값은 다시 볼 수 없습니다)
        </label>
        {replace && <CredentialFields type={channel.type} mode={mode} onModeChange={setMode} />}
        <FormActions>
          <ErrorMessage error={update.error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={update.isPending}>
              저장
            </Button>
            <Button variant="secondary" onClick={onClose}>
              취소
            </Button>
          </div>
        </FormActions>
      </form>
    </Modal>
  );
}
