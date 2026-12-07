import { type CreateCampaignInput, MAX_BATCH_RECIPIENTS } from '@notifyhub/contracts';
import { parseRecipients } from '@notifyhub/shared/recipients';
import { nextOccurrence, type Schedule } from '@notifyhub/shared/schedule';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useApi } from '../lib/api';
import { recipientsToText, WEEKDAYS } from '../lib/campaign';
import { formatDate, formatRelative } from '../lib/format';
import { campaignsPath, queryKeys, useChannels, useTemplates } from '../lib/queries';
import type { Campaign, CampaignFrequency } from '../lib/types';
import { CHANNEL_NAMES } from './icons';
import {
  ChannelAudience,
  needsRecipients,
  RecipientNotice,
  recipientPlaceholder,
  sendsToChannel,
} from './recipient-notice';
import { readable } from './send-message';
import { TemplatePreview } from './template-fields';
import {
  Button,
  controlClass,
  EmptyState,
  ErrorMessage,
  Field,
  Panel,
  QueryState,
  TextField,
} from './ui';

const SHOWN_ERRORS = 3;
const FREQUENCIES: [CampaignFrequency, string][] = [
  ['DAILY', '매일'],
  ['WEEKLY', '매주'],
  ['MONTHLY', '매월'],
];

/** 지금 이후 첫 실행 시각. 일정이 아직 덜 채워졌으면 null. */
function nextRunOf(schedule: Schedule): string | null {
  if (schedule.frequency === 'WEEKLY' && (schedule.weekdays ?? []).length === 0) {
    return null;
  }

  try {
    return nextOccurrence(schedule, new Date()).toISOString();
  } catch {
    return null;
  }
}

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** 브라우저가 아는 시간대. 목록에 없는 UTC와 현재 시간대는 덧붙인다. */
function timezones(current: string): string[] {
  const all = Intl.supportedValuesOf('timeZone');

  return [...new Set(['UTC', current, ...all])].sort((a, b) => a.localeCompare(b));
}

/**
 * 반복 발송을 만들거나 고친다. 고친 내용은 다음 실행부터 반영된다(이미 만든 대량 발송은 그대로).
 * 시간대는 기본으로 지금 쓰는 브라우저의 시간대다.
 */
export function CampaignForm({
  projectId,
  campaign,
  open,
  onClose,
}: {
  projectId: string;
  campaign?: Campaign;
  open: boolean;
  onClose: () => void;
}) {
  const api = useApi();
  const client = useQueryClient();
  const navigate = useNavigate();
  const channels = useChannels(projectId);
  const templates = useTemplates(projectId);
  const [name, setName] = useState(campaign?.name ?? '');
  const [channelId, setChannelId] = useState(campaign?.channelId ?? '');
  const [templateId, setTemplateId] = useState(campaign?.templateId ?? '');
  const [subject, setSubject] = useState(campaign?.subject ?? '');
  const [text, setText] = useState(campaign?.text ?? '');
  const [list, setList] = useState<string | undefined>(undefined);
  const [frequency, setFrequency] = useState<CampaignFrequency>(campaign?.frequency ?? 'DAILY');
  const [time, setTime] = useState(campaign?.time ?? '09:00');
  const [timezone, setTimezone] = useState(campaign?.timezone ?? browserZone());
  const [weekdays, setWeekdays] = useState<number[]>(campaign?.weekdays ?? [1]);
  const [dayOfMonth, setDayOfMonth] = useState(campaign?.dayOfMonth ?? 1);
  const zones = useMemo(() => timezones(timezone), [timezone]);
  const usable = channels.data?.data.filter((channel) => channel.enabled) ?? [];
  const channel = usable.find((item) => item.id === channelId) ?? usable[0];
  const template = templates.data?.data.find((item) => item.id === templateId);
  // 고치는 중이면 저장된 받는 사람으로 입력란을 채운다. 템플릿 변수 이름은 템플릿이 읽힌 뒤에 알 수 있다.
  const listText =
    list ??
    (campaign?.recipients ? recipientsToText(campaign.recipients, template?.variables ?? []) : '');
  const names = template?.variables ?? [];
  // Slack/Discord는 받는 사람 없이 채널로 1건을 보낸다. 받는 사람 입력란 대신 변수 값만 받는다.
  // 이전에 받는 사람을 넣어 만든 캠페인은 입력란을 그대로 보여 줘서, 비우면 1건으로 바꿀 수 있게 한다.
  const legacyList = Boolean(campaign?.recipientCount);
  const toChannel = sendsToChannel(channel?.type) && !legacyList;
  const [values, setValues] = useState<Record<string, string>>(campaign?.variables ?? {});
  const parsed = parseRecipients(toChannel ? '' : listText, names);
  const tooMany = parsed.recipients.length > MAX_BATCH_RECIPIENTS;
  const filled = names.every((name) => (values[name] ?? '').trim().length > 0);
  const schedule: Schedule = {
    frequency,
    time,
    timezone,
    weekdays: frequency === 'WEEKLY' ? weekdays : undefined,
    dayOfMonth: frequency === 'MONTHLY' ? dayOfMonth : undefined,
  };
  const next = nextRunOf(schedule);

  const save = useMutation({
    mutationFn: (body: Partial<CreateCampaignInput>) =>
      campaign
        ? api<Campaign>(`${campaignsPath(projectId)}/${campaign.id}`, { method: 'PATCH', body })
        : api<Campaign>(campaignsPath(projectId), { method: 'POST', body }),
    onSuccess: async (saved) => {
      await client.invalidateQueries({ queryKey: queryKeys.campaigns(projectId) });
      onClose();

      if (!campaign) {
        await navigate({
          to: '/projects/$projectId/campaigns/$campaignId',
          params: { projectId, campaignId: saved.id },
        });
      }
    },
  });

  const ready =
    Boolean(channel) &&
    name.trim().length > 0 &&
    (parsed.recipients.length > 0 || !needsRecipients(channel?.type)) &&
    (!toChannel || filled) &&
    parsed.errors.length === 0 &&
    !tooMany &&
    next !== null &&
    (template !== undefined || text.trim().length > 0);

  return (
    <Panel title={campaign ? '캠페인 수정' : '새 캠페인'} open={open} onClose={onClose}>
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
          onSubmit={(event) => {
            event.preventDefault();

            if (!channel) {
              return;
            }

            save.mutate({
              name: name.trim(),
              channelId: channel.id,
              ...(template
                ? {
                    templateId: template.id,
                    // 채널로 보내는 캠페인은 받는 사람 행이 없어서 변수를 한 벌로 받는다.
                    ...(toChannel && names.length > 0
                      ? {
                          variables: Object.fromEntries(
                            names.map((name) => [name, values[name] ?? '']),
                          ),
                        }
                      : {}),
                  }
                : { subject: subject.trim() || undefined, text }),
              // 받는 사람이 없으면 서버가 채널로 1건을 보내는 캠페인으로 저장한다.
              // 수정에서는 빈 목록을 보내야 이전에 저장한 받는 사람이 지워진다(만들 때는 빈 목록을 받지 않는다).
              recipients:
                parsed.recipients.length > 0 ? parsed.recipients : campaign ? [] : undefined,
              frequency,
              time,
              timezone,
              ...(frequency === 'WEEKLY' ? { weekdays } : {}),
              ...(frequency === 'MONTHLY' ? { dayOfMonth } : {}),
            });
          }}
        >
          <TextField
            label="이름"
            name="name"
            value={name}
            maxLength={100}
            required
            onChange={(event) => setName(event.target.value)}
          />
          <Field label="보낼 채널">
            <select
              className={controlClass}
              value={channel?.id ?? ''}
              onChange={(event) => setChannelId(event.target.value)}
            >
              {usable.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {CHANNEL_NAMES[item.type]}
                </option>
              ))}
            </select>
          </Field>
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
          {template ? (
            <TemplatePreview subject={template.subject} body={template.body} values={{}} />
          ) : (
            <>
              <TextField
                label="제목 (선택)"
                name="subject"
                value={subject}
                maxLength={200}
                onChange={(event) => setSubject(event.target.value)}
              />
              <Field label="내용">
                <textarea
                  className={controlClass}
                  name="text"
                  rows={4}
                  required
                  maxLength={10000}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
              </Field>
            </>
          )}
          {toChannel ? (
            <ChannelAudience
              type={channel?.type}
              names={names}
              values={values}
              onChange={(name, value) => setValues((current) => ({ ...current, [name]: value }))}
            />
          ) : (
            <>
              <Field
                label={`받는 사람 (한 줄에 한 명, 최대 ${MAX_BATCH_RECIPIENTS.toLocaleString()}명${
                  needsRecipients(channel?.type) ? '' : ', 선택'
                })`}
              >
                <textarea
                  className={`${controlClass} font-mono text-xs`}
                  rows={6}
                  value={listText}
                  spellCheck={false}
                  placeholder={recipientPlaceholder(channel?.type, names)}
                  onChange={(event) => setList(event.target.value)}
                />
              </Field>
              <RecipientNotice type={channel?.type} count={parsed.recipients.length} />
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
              </div>
            </>
          )}
          <fieldset className="space-y-3 border-t border-line pt-4">
            <legend className="mb-1 text-sm font-medium">언제 보낼까요</legend>
            <div className="flex flex-wrap gap-2">
              <select
                aria-label="주기"
                className={`${controlClass} w-auto`}
                value={frequency}
                onChange={(event) => setFrequency(event.target.value as CampaignFrequency)}
              >
                {FREQUENCIES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              {frequency === 'MONTHLY' && (
                <select
                  aria-label="날짜"
                  className={`${controlClass} w-auto`}
                  value={dayOfMonth}
                  onChange={(event) => setDayOfMonth(Number(event.target.value))}
                >
                  {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
                    <option key={day} value={day}>
                      {day}일
                    </option>
                  ))}
                </select>
              )}
              <input
                type="time"
                aria-label="시각"
                required
                className={`${controlClass} w-auto`}
                value={time}
                onChange={(event) => setTime(event.target.value)}
              />
            </div>
            {frequency === 'WEEKLY' && (
              <fieldset className="flex flex-wrap gap-1.5">
                <legend className="sr-only">요일</legend>
                {WEEKDAYS.map((label, index) => {
                  const day = index + 1;
                  const on = weekdays.includes(day);

                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={on}
                      className={`size-9 rounded-full border text-sm font-medium ${
                        on ? 'border-accent bg-accent text-white' : 'border-line text-muted'
                      }`}
                      onClick={() =>
                        setWeekdays(
                          on ? weekdays.filter((item) => item !== day) : [...weekdays, day],
                        )
                      }
                    >
                      {label}
                    </button>
                  );
                })}
              </fieldset>
            )}
            {frequency === 'MONTHLY' && dayOfMonth > 28 && (
              <p className="text-xs text-muted">
                {dayOfMonth}일이 없는 달에는 그 달의 마지막 날에 보냅니다.
              </p>
            )}
            <Field label="시간대">
              <select
                className={controlClass}
                value={timezone}
                onChange={(event) => setTimezone(event.target.value)}
              >
                {zones.map((zone) => (
                  <option key={zone} value={zone}>
                    {zone}
                    {zone === browserZone() ? ' (이 브라우저)' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <p aria-live="polite" className="min-h-4 text-xs text-muted">
              {next
                ? `다음 실행: ${formatDate(next)} (${formatRelative(next)})`
                : '요일을 하나 이상 고르세요'}
            </p>
          </fieldset>
          {campaign && (
            <p className="text-xs text-muted">
              고친 내용은 다음 실행부터 적용됩니다. 이미 보낸 대량 발송은 바뀌지 않습니다.
            </p>
          )}
          <ErrorMessage error={readable(save.error)} />
          <Button type="submit" disabled={save.isPending || !ready}>
            {campaign ? '저장' : '만들기'}
          </Button>
        </form>
      </QueryState>
    </Panel>
  );
}
