import type { Campaign } from './types';

export const WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일'] as const;

/** "매일 09:00", "매주 월·수 09:00", "매월 15일 09:00". 시간대는 따로 보여준다. */
export function scheduleLabel(
  campaign: Pick<Campaign, 'frequency' | 'time' | 'weekdays' | 'dayOfMonth'>,
): string {
  if (campaign.frequency === 'WEEKLY') {
    return `매주 ${campaign.weekdays.map((day) => WEEKDAYS[day - 1]).join('·')} ${campaign.time}`;
  }

  if (campaign.frequency === 'MONTHLY') {
    return `매월 ${campaign.dayOfMonth}일 ${campaign.time}`;
  }

  return `매일 ${campaign.time}`;
}

/** 받는 사람이 없으면(Slack/Discord) 채널에 설정한 곳으로 1건을 보낸다. */
export const audienceLabel = (recipientCount: number) =>
  recipientCount > 0 ? `${recipientCount.toLocaleString()}명` : '채널로 1건';

export const REASONS: Record<string, string> = {
  MISSED: '예정 시각에 실행하지 못해 건너뜀',
  USAGE_LIMIT_EXCEEDED: '이번 달 발송 상한이 모자람',
  CHANNEL_NOT_AVAILABLE: '채널이 없거나 꺼져 있음',
  TEMPLATE_NOT_AVAILABLE: '템플릿이 없음',
  TEMPLATE_VARIABLES_MISSING: '템플릿 변수가 모자란 받는 사람이 있음',
  TEMPLATE_RENDER_INVALID: '템플릿 결과가 올바르지 않은 받는 사람이 있음',
  VALIDATION: '받는 사람 주소가 올바르지 않음',
};

export const runReason = (reason: string | null) => (reason ? (REASONS[reason] ?? reason) : '');

/** 받는 사람을 입력란의 글로 되돌린다. 템플릿 변수가 있으면 머리글이 있는 CSV다. */
export function recipientsToText(
  recipients: NonNullable<Campaign['recipients']>,
  variableNames: string[],
): string {
  if (variableNames.length === 0) {
    return recipients.map((recipient) => recipient.to).join('\n');
  }

  const quote = (value: string) =>
    /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

  return [
    ['to', ...variableNames].join(','),
    ...recipients.map((recipient) =>
      [recipient.to, ...variableNames.map((name) => recipient.variables?.[name] ?? '')]
        .map(quote)
        .join(','),
    ),
  ].join('\n');
}
