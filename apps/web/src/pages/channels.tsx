import type { ChannelType, UpdateChannelInput } from '@notifyhub/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useState } from 'react';
import {
  ConfigFields,
  CredentialFields,
  readChannelSettings,
  useCredentialMode,
} from '../components/channel-fields';
import {
  Badge,
  Button,
  Card,
  controlClass,
  ErrorMessage,
  Field,
  QueryState,
  TextField,
} from '../components/ui';
import { useApi } from '../lib/api';
import { formatDate } from '../lib/format';
import { queryKeys, useChannels } from '../lib/queries';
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
  const refresh = useRefreshChannels(projectId);
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = channels.data?.data.find((channel) => channel.id === editingId);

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
      <CreateChannel projectId={projectId} />

      <Card title="채널">
        <ErrorMessage error={toggle.error ?? remove.error} />
        <QueryState query={channels} empty="아직 채널이 없습니다.">
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1">이름</th>
                <th>타입</th>
                <th>상태</th>
                <th>최대 시도</th>
                <th>생성</th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {channels.data?.data.map((channel) => (
                <tr key={channel.id}>
                  <td className="py-2">
                    {channel.name}
                    <div className="font-mono text-xs text-slate-400">{channel.id}</div>
                  </td>
                  <td>{channel.type}</td>
                  <td>
                    {channel.enabled ? <Badge tone="green">사용</Badge> : <Badge>중지</Badge>}
                  </td>
                  <td>{channel.maxAttempts}</td>
                  <td>{formatDate(channel.createdAt)}</td>
                  <td className="space-x-1 whitespace-nowrap text-right">
                    <Button variant="secondary" onClick={() => setEditingId(channel.id)}>
                      수정
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={toggle.isPending}
                      onClick={() => toggle.mutate(channel)}
                    >
                      {channel.enabled ? '중지' : '사용'}
                    </Button>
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
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </QueryState>
      </Card>

      {editing && (
        <EditChannel key={editing.id} channel={editing} onClose={() => setEditingId(null)} />
      )}
    </>
  );
}

function CreateChannel({ projectId }: { projectId: string }) {
  const api = useApi();
  const refresh = useRefreshChannels(projectId);
  const [type, setType] = useState<ChannelType>('SLACK');
  const [mode, setMode] = useCredentialMode();
  // 성공하면 폼을 새로 만들어 입력한 자격 증명을 지운다.
  const [formKey, setFormKey] = useState(0);

  const create = useMutation({
    mutationFn: (body: object) => api('/v1/channels', { method: 'POST', body }),
    gcTime: 0,
    onSuccess: async () => {
      setFormKey((key) => key + 1);
      await refresh();
    },
  });

  return (
    <Card title="새 채널">
      <form
        key={`${formKey}-${type}`}
        className="grid gap-3 sm:grid-cols-2"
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
          <select
            className={controlClass}
            value={type}
            onChange={(event) => {
              setType(event.target.value as ChannelType);
              setMode('webhook');
              create.reset();
            }}
          >
            {TYPES.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </Field>
        <TextField label="이름" name="name" required maxLength={100} />
        <CredentialFields type={type} mode={mode} onModeChange={setMode} />
        <ConfigFields type={type} mode={mode} />
        <div className="sm:col-span-2">
          <Button type="submit" disabled={create.isPending}>
            추가
          </Button>
        </div>
      </form>
      <ErrorMessage error={create.error} />
    </Card>
  );
}

function EditChannel({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const api = useApi();
  const refresh = useRefreshChannels(channel.projectId);
  const usesBot = Boolean(channel.config.channel ?? channel.config.channelId);
  const [replace, setReplace] = useState(false);
  const [mode, setMode] = useCredentialMode(usesBot ? 'bot' : 'webhook');
  // 자격 증명을 바꾸지 않으면 연결 방식은 지금 것을 따른다.
  const shownMode = replace ? mode : usesBot ? 'bot' : 'webhook';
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
    <Card title={`"${channel.name}" 수정`}>
      <form
        className="grid gap-3 sm:grid-cols-2"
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
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            checked={replace}
            onChange={(event) => setReplace(event.target.checked)}
          />
          자격 증명 교체 (저장된 값은 다시 볼 수 없습니다)
        </label>
        {replace && <CredentialFields type={channel.type} mode={mode} onModeChange={setMode} />}
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" disabled={update.isPending}>
            저장
          </Button>
          <Button variant="secondary" onClick={onClose}>
            취소
          </Button>
        </div>
      </form>
      <ErrorMessage error={update.error} />
    </Card>
  );
}
