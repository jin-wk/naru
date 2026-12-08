import { type CreateMessageInput, MAX_SCHEDULE_DAYS } from '@naru/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { ApiError, useApi } from '../lib/api';
import { formatDate, formatRelative } from '../lib/format';
import { messagesPath, queryKeys, useChannels, useTemplates } from '../lib/queries';
import type { Channel, Message, Template } from '../lib/types';
import { DateTimePicker, toLocalInput } from './date-time-picker';
import { CHANNEL_NAMES, ChannelIcon, SendIcon } from './icons';
import { Select } from './select';
import { readVariables, TemplatePreview, useVariables, VariableFields } from './template-fields';
import {
  Button,
  controlClass,
  EmptyState,
  ErrorMessage,
  Field,
  FormActions,
  Modal,
  QueryState,
  TextField,
} from './ui';

/** 자주 쓰는 예약 시각. 누르면 입력란에 채워지고, 그 뒤에 직접 고칠 수 있다. */
export const PRESETS: { label: string; at: () => Date }[] = [
  { label: '1시간 후', at: () => new Date(Date.now() + 3_600_000) },
  {
    label: '내일 오전 9시',
    at: () => {
      const date = new Date();

      date.setDate(date.getDate() + 1);
      date.setHours(9, 0, 0, 0);

      return date;
    },
  },
  {
    label: '다음 주 월요일 오전 9시',
    at: () => {
      const date = new Date();

      // 오늘이 월요일이면 7일 뒤, 아니면 다가오는 월요일
      date.setDate(date.getDate() + ((8 - date.getDay()) % 7 || 7));
      date.setHours(9, 0, 0, 0);

      return date;
    },
  },
];

/** 보낼 시각이 거절되면 이유를 한국어로 바꿔 보여준다. 그 밖의 오류는 그대로 둔다. */
export function readable(error: unknown) {
  const [detail] =
    error instanceof ApiError && Array.isArray(error.details)
      ? (error.details as { path?: string[] }[])
      : [];

  if (detail?.path?.[0] === 'scheduledAt') {
    return new Error(
      `보낼 시각은 지금 이후, ${MAX_SCHEDULE_DAYS}일 이내여야 합니다. 시각을 다시 골라 주세요.`,
    );
  }

  return error;
}

/** 패널을 닫아도 작성하던 내용과 Idempotency-Key는 남는다. */
export function SendMessage({
  projectId,
  open,
  onClose,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
}) {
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
  const [later, setLater] = useState(false);
  const [scheduledAt, setScheduledAt] = useState('');
  // 고른 시각이 언제인지 상대·절대 시각으로 다시 보여준다. 비었거나 형식이 틀리면 숨긴다.
  const scheduledDate = scheduledAt ? new Date(scheduledAt) : null;
  const scheduledIso =
    scheduledDate && !Number.isNaN(scheduledDate.getTime()) ? scheduledDate.toISOString() : null;

  const send = useMutation({
    mutationFn: (body: CreateMessageInput) =>
      api<Message>(messagesPath(projectId), {
        method: 'POST',
        body,
        headers: { 'idempotency-key': idempotencyKey },
      }),
    onSuccess: async (message) => {
      await client.invalidateQueries({ queryKey: queryKeys.messages(projectId) });
      void client.invalidateQueries({ queryKey: queryKeys.usage(projectId) });
      void client.invalidateQueries({ queryKey: queryKeys.quota });
      await navigate({
        to: '/projects/$projectId/messages/$messageId',
        params: { projectId, messageId: message.id },
      });
    },
  });

  const usable = channels.data?.data.filter((channel) => channel.enabled) ?? [];

  return (
    <Modal size="lg" title="메시지 보내기" open={open} onClose={onClose}>
      <QueryState
        query={channels}
        empty={
          <EmptyState
            title="먼저 채널이 필요합니다"
            action={
              <Link
                to="/projects/$projectId/channels"
                params={{ projectId }}
                className="font-medium text-accent underline"
              >
                채널 추가하러 가기
              </Link>
            }
          />
        }
      >
        <form
          className="space-y-4"
          onChange={() => setIdempotencyKey(crypto.randomUUID())}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);

            send.mutate({
              scheduledAt: later
                ? new Date(String(data.get('scheduledAt'))).toISOString()
                : undefined,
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
            <legend className="mb-2 text-sm font-medium">보낼 채널</legend>
            {usable.length === 0 && (
              <p className="text-sm text-muted">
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
              <Select
                value={template ? templateId : ''}
                onChange={setTemplateId}
                options={[
                  { value: '', label: '사용하지 않음' },
                  ...(templates.data?.data.map((item) => ({ value: item.id, label: item.name })) ??
                    []),
                ]}
              />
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
          <div className="space-y-3 border-t border-line pt-4">
            <label className="flex items-center gap-2.5 text-sm font-medium">
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={later}
                onChange={(event) => setLater(event.target.checked)}
              />
              나중에 보내기
            </label>
            {later && (
              <div className="space-y-1.5">
                <DateTimePicker
                  label={`보낼 시각 (${MAX_SCHEDULE_DAYS}일 이내)`}
                  name="scheduledAt"
                  value={scheduledAt}
                  onChange={(next) => {
                    setScheduledAt(next);
                    // 값이 코드로 바뀌면 form의 change 이벤트가 없어서 키를 직접 새로 만든다.
                    setIdempotencyKey(crypto.randomUUID());
                  }}
                  min={new Date(Date.now() + 60_000)}
                  max={new Date(Date.now() + MAX_SCHEDULE_DAYS * 86_400_000)}
                />
                <div className="flex flex-wrap gap-1.5">
                  {PRESETS.map((preset) => (
                    <Button
                      key={preset.label}
                      variant="secondary"
                      className="px-2.5 py-1 text-xs"
                      onClick={() => {
                        setScheduledAt(toLocalInput(preset.at()));
                        // 프로그램으로 바꾼 값은 form의 change 이벤트를 만들지 않는다.
                        setIdempotencyKey(crypto.randomUUID());
                      }}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
                <p aria-live="polite" className="min-h-4 text-xs text-muted">
                  {scheduledIso && `${formatDate(scheduledIso)} (${formatRelative(scheduledIso)})`}
                </p>
              </div>
            )}
          </div>
          <FormActions>
            <ErrorMessage error={readable(send.error)} />
            <Button
              type="submit"
              disabled={send.isPending || selected.length === 0 || (later && !scheduledAt)}
            >
              <SendIcon />
              {later ? '예약하기' : '보내기'}
            </Button>
          </FormActions>
        </form>
      </QueryState>
    </Modal>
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
    <div
      className={`rounded-lg border ${checked ? 'border-muted bg-raised' : 'border-line hover:bg-raised/60'}`}
    >
      {/* 여백까지 label에 두어 테두리 안 어디를 눌러도 선택된다. */}
      <label className="flex cursor-pointer items-center gap-3 p-3 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-accent"
          checked={checked}
          onChange={onToggle}
        />
        <ChannelIcon type={channel.type} className="size-4 text-muted" />
        <span className="min-w-0 flex-1 truncate font-medium">{channel.name}</span>
        <span className="text-xs text-muted">{CHANNEL_NAMES[channel.type]}</span>
      </label>
      {checked && (email || telegram) && (
        <div className="px-3 pb-3">
          <input
            className={`${controlClass} w-full`}
            name={`to-${channel.id}`}
            aria-label={`${channel.name} 받는 사람`}
            type={email ? 'email' : 'text'}
            required={email || !channel.config.chatId}
            placeholder={email ? '받는 이메일' : (channel.config.chatId ?? 'Chat ID')}
          />
        </div>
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
