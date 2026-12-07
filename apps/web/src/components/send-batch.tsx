import {
  type CreateBatchInput,
  MAX_BATCH_RECIPIENTS,
  MAX_SCHEDULE_DAYS,
} from '@notifyhub/contracts';
import { parseRecipients } from '@notifyhub/shared/recipients';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useApi } from '../lib/api';
import { formatDate, formatRelative } from '../lib/format';
import { batchesPath, queryKeys, useChannels, useTemplates } from '../lib/queries';
import type { Batch } from '../lib/types';
import { DateTimePicker, toLocalInput } from './date-time-picker';
import { CHANNEL_NAMES, ChannelIcon, SendIcon } from './icons';
import { needsRecipients, recipientPlaceholder, sendsToChannel } from './recipient-notice';
import { Select } from './select';
import { PRESETS, readable } from './send-message';
import { TemplatePreview } from './template-fields';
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

const SHOWN_ERRORS = 3;

/** 한 채널의 여러 사람에게 같은 내용을 보낸다. 패널을 닫아도 작성하던 내용은 남는다. */
export function SendBatch({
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
  const templates = useTemplates(projectId);
  const [channelId, setChannelId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [list, setList] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [later, setLater] = useState(false);
  const [scheduledAt, setScheduledAt] = useState('');
  // Slack/Discord는 채널 하나로 1건이라 대량 발송이 의미 없다. 메시지 보내기를 쓴다.
  const usable =
    channels.data?.data.filter((item) => item.enabled && !sendsToChannel(item.type)) ?? [];
  const channel = usable.find((item) => item.id === channelId) ?? usable[0];
  const template = templates.data?.data.find((item) => item.id === templateId);
  const names = template?.variables ?? [];
  const parsed = parseRecipients(list, names);
  const tooMany = parsed.recipients.length > MAX_BATCH_RECIPIENTS;
  const scheduledDate = scheduledAt ? new Date(scheduledAt) : null;
  const scheduledIso =
    scheduledDate && !Number.isNaN(scheduledDate.getTime()) ? scheduledDate.toISOString() : null;
  const rekey = () => setIdempotencyKey(crypto.randomUUID());

  const send = useMutation({
    mutationFn: (body: CreateBatchInput) =>
      api<Batch>(batchesPath(projectId), {
        method: 'POST',
        body,
        headers: { 'idempotency-key': idempotencyKey },
      }),
    onSuccess: async (batch) => {
      await client.invalidateQueries({ queryKey: queryKeys.batches(projectId) });
      void client.invalidateQueries({ queryKey: queryKeys.quota });
      await navigate({
        to: '/projects/$projectId/batches/$batchId',
        params: { projectId, batchId: batch.id },
      });
    },
  });

  const ready =
    Boolean(channel) &&
    (parsed.recipients.length > 0 || !needsRecipients(channel?.type)) &&
    parsed.errors.length === 0 &&
    !tooMany &&
    !(later && !scheduledIso);

  return (
    <Modal size="lg" title="대량 발송" open={open} onClose={onClose}>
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
          onChange={rekey}
          onSubmit={(event) => {
            event.preventDefault();

            if (!channel) {
              return;
            }

            const data = new FormData(event.currentTarget);

            send.mutate({
              channelId: channel.id,
              scheduledAt: later && scheduledIso ? scheduledIso : undefined,
              ...(template
                ? { templateId: template.id }
                : {
                    subject: String(data.get('subject')).trim() || undefined,
                    text: String(data.get('text')),
                  }),
              // 받는 사람이 없으면 보내지 않는다. 서버가 채널로 1건을 보낸다.
              recipients: parsed.recipients.length > 0 ? parsed.recipients : undefined,
            });
          }}
        >
          {usable.length === 0 && (
            <p className="rounded-lg border border-line bg-raised px-3 py-2 text-xs text-muted">
              대량 발송은 받는 사람이 있는 채널(이메일, Telegram)로만 보냅니다. Slack과 Discord는
              메시지 보내기를 쓰거나 캠페인으로 정기 발송하세요.
            </p>
          )}
          <Field label="보낼 채널">
            <Select
              value={channel?.id ?? ''}
              onChange={setChannelId}
              options={usable.map((item) => ({
                value: item.id,
                label: item.name,
                prefix: (
                  <ChannelIcon
                    type={item.type}
                    className="size-4 shrink-0 text-muted"
                    aria-hidden="true"
                  />
                ),
                hint: CHANNEL_NAMES[item.type],
              }))}
            />
          </Field>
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
          {template ? (
            <TemplatePreview subject={template.subject} body={template.body} values={{}} />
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
          <Field
            label={`받는 사람 (한 줄에 한 명, 최대 ${MAX_BATCH_RECIPIENTS.toLocaleString()}명${
              needsRecipients(channel?.type) ? '' : ', 선택'
            })`}
          >
            <textarea
              className={`${controlClass} font-mono text-xs`}
              name="recipients"
              rows={8}
              value={list}
              spellCheck={false}
              placeholder={recipientPlaceholder(channel?.type, names)}
              onChange={(event) => setList(event.target.value)}
            />
          </Field>
          {names.length > 0 ? (
            <p className="text-xs text-muted">
              첫 줄은 머리글(<code>to,{names.join(',')}</code>)이고, 이어지는 줄은 같은 순서의
              값입니다. 쉼표가 들어 있는 값은 큰따옴표로 감쌉니다.
            </p>
          ) : null}
          <div aria-live="polite" className="space-y-1 text-xs">
            <p className={tooMany ? 'text-bad' : 'text-muted'}>
              {parsed.recipients.length.toLocaleString()}명
              {tooMany &&
                ` — 한 번에 ${MAX_BATCH_RECIPIENTS.toLocaleString()}명까지 보낼 수 있습니다`}
            </p>
            {parsed.errors.slice(0, SHOWN_ERRORS).map((error) => (
              <p key={`${error.line}-${error.message}`} className="text-bad">
                {error.line}번째 줄: {error.message}
              </p>
            ))}
            {parsed.errors.length > SHOWN_ERRORS && (
              <p className="text-bad">그 밖에 {parsed.errors.length - SHOWN_ERRORS}건</p>
            )}
          </div>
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
                    rekey();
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
                        rekey();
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
            <Button type="submit" disabled={send.isPending || !ready}>
              <SendIcon />
              {later
                ? '예약하기'
                : parsed.recipients.length > 0
                  ? `${parsed.recipients.length.toLocaleString()}명에게 보내기`
                  : '보내기'}
            </Button>
          </FormActions>
        </form>
      </QueryState>
    </Modal>
  );
}
