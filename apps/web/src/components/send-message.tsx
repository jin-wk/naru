import type { CreateMessageInput } from '@notifyhub/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useApi } from '../lib/api';
import { messagesPath, queryKeys, useChannels, useTemplates } from '../lib/queries';
import type { Channel, Message, Template } from '../lib/types';
import { readVariables, TemplatePreview, useVariables, VariableFields } from './template-fields';
import { Button, Card, controlClass, ErrorMessage, Field, QueryState, TextField } from './ui';

export function SendMessage({ projectId }: { projectId: string }) {
  const api = useApi();
  const client = useQueryClient();
  const navigate = useNavigate();
  const channels = useChannels(projectId);
  const [selected, setSelected] = useState<string[]>([]);
  const templates = useTemplates(projectId);
  const [templateId, setTemplateId] = useState('');
  const template = templates.data?.data.find((item) => item.id === templateId);
  // 같은 내용을 다시 제출하면(연타, 응답 유실) 한 번만 생성된다. 내용을 바꾸면 새 키가 된다.
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const send = useMutation({
    mutationFn: (body: CreateMessageInput) =>
      api<Message>(messagesPath(projectId), {
        method: 'POST',
        body,
        headers: { 'idempotency-key': idempotencyKey },
      }),
    onSuccess: async (message) => {
      await client.invalidateQueries({ queryKey: queryKeys.messages(projectId) });
      await navigate({
        to: '/projects/$projectId/messages/$messageId',
        params: { projectId, messageId: message.id },
      });
    },
  });

  const usable = channels.data?.data.filter((channel) => channel.enabled) ?? [];

  return (
    <Card title="메시지 보내기">
      <QueryState query={channels} empty="먼저 채널을 추가하세요.">
        <form
          className="space-y-3"
          onChange={() => setIdempotencyKey(crypto.randomUUID())}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);

            send.mutate({
              ...(template
                ? { templateId: template.id, variables: readVariables(data, template.variables) }
                : {
                    subject: String(data.get('subject')).trim() || undefined,
                    text: String(data.get('text')),
                  }),
              targets: usable
                .filter((channel) => selected.includes(channel.id))
                .map((channel) => ({
                  channelId: channel.id,
                  to: String(data.get(`to-${channel.id}`) ?? '').trim() || undefined,
                })),
            });
          }}
        >
          <fieldset className="space-y-2">
            <legend className="text-sm text-slate-600">보낼 채널</legend>
            {usable.length === 0 && (
              <p className="text-sm text-slate-500">
                사용 중인 채널이 없습니다.{' '}
                <Link
                  to="/projects/$projectId/channels"
                  params={{ projectId }}
                  className="underline"
                >
                  채널 관리
                </Link>
              </p>
            )}
            {usable.map((channel) => (
              <Target
                key={channel.id}
                channel={channel}
                checked={selected.includes(channel.id)}
                onToggle={() =>
                  setSelected((ids) =>
                    ids.includes(channel.id)
                      ? ids.filter((id) => id !== channel.id)
                      : [...ids, channel.id],
                  )
                }
              />
            ))}
          </fieldset>
          {Boolean(templates.data?.data.length) && (
            <Field label="템플릿">
              <select
                className={controlClass}
                value={template ? templateId : ''}
                onChange={(event) => setTemplateId(event.target.value)}
              >
                <option value="">사용하지 않음</option>
                {templates.data?.data.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <ErrorMessage error={templates.error} />
          {template ? (
            <TemplateInputs key={template.id} template={template} />
          ) : (
            <>
              <TextField label="제목 (선택)" name="subject" maxLength={200} />
              <Field label="내용">
                <textarea
                  className={controlClass}
                  name="text"
                  rows={4}
                  required
                  maxLength={10000}
                />
              </Field>
            </>
          )}
          <Button type="submit" disabled={send.isPending || selected.length === 0}>
            보내기
          </Button>
        </form>
        <ErrorMessage error={send.error} />
      </QueryState>
    </Card>
  );
}

function Target({
  channel,
  checked,
  onToggle,
}: {
  channel: Channel;
  checked: boolean;
  onToggle: () => void;
}) {
  const email = channel.type === 'EMAIL';
  const telegram = channel.type === 'TELEGRAM';

  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={checked} onChange={onToggle} />
        {channel.name} <span className="text-slate-400">{channel.type}</span>
      </label>
      {checked && (email || telegram) && (
        <input
          className={`${controlClass} max-w-72`}
          name={`to-${channel.id}`}
          aria-label={`${channel.name} 받는 사람`}
          type={email ? 'email' : 'text'}
          required={email || !channel.config.chatId}
          placeholder={email ? '받는 이메일' : (channel.config.chatId ?? 'Chat ID')}
        />
      )}
    </div>
  );
}

function TemplateInputs({ template }: { template: Template }) {
  const [values, setValue] = useVariables();

  return (
    <>
      <VariableFields names={template.variables} values={values} onChange={setValue} />
      <TemplatePreview subject={template.subject} body={template.body} values={values} />
    </>
  );
}
