import type { ChannelType } from '@notifyhub/contracts';
import { TextField } from './ui';

const FIXED_DESTINATION: Partial<Record<ChannelType, string>> = {
  SLACK: 'Slack',
  DISCORD: 'Discord',
};

/** 받는 사람이 꼭 있어야 하는 채널은 이메일뿐이다. */
export const needsRecipients = (type?: ChannelType) => type === 'EMAIL';

/**
 * Slack과 Discord는 받는 사람 값을 쓰지 않고, 채널에 설정한 곳 하나로 1건을 보낸다.
 * 이 채널에서는 받는 사람 입력란을 숨기고 템플릿 변수만 받는다.
 */
export const sendsToChannel = (type?: ChannelType) =>
  type !== undefined && FIXED_DESTINATION[type] !== undefined;

/** 받는 사람 입력란의 예시. 채널마다 쓰는 값이 달라서 이메일 주소를 그대로 보여 주면 헷갈린다. */
export function recipientPlaceholder(type: ChannelType | undefined, variables: string[]): string {
  if (variables.length > 0) {
    return `to,${variables.join(',')}\na@example.com,${variables.map(() => '값').join(',')}`;
  }

  if (type === 'TELEGRAM') {
    return '123456789\n987654321';
  }

  return type && FIXED_DESTINATION[type]
    ? '비워 두면 채널로 1건을 보냅니다'
    : 'a@example.com\nb@example.com';
}

/**
 * 받는 사람 없이 채널로 1건을 보내는 채널(Slack, Discord)의 입력. 템플릿에 변수가 있으면
 * 받는 사람 행 대신 변수마다 값을 하나씩 받는다(모든 발송에 같은 값이 들어간다).
 */
export function ChannelAudience({
  type,
  names,
  values,
  onChange,
}: {
  type?: ChannelType;
  names: string[];
  values: Record<string, string>;
  onChange: (name: string, value: string) => void;
}) {
  const label = type ? FIXED_DESTINATION[type] : undefined;

  return (
    <div className="space-y-3">
      <p className="rounded-lg border border-line bg-raised px-3 py-2 text-xs text-muted">
        {label} 채널은 받는 사람 없이, 채널에 설정한 곳으로 1건을 보냅니다.
      </p>
      {names.map((name) => (
        <TextField
          key={name}
          label={`변수: ${name}`}
          name={`variable-${name}`}
          value={values[name] ?? ''}
          maxLength={1000}
          required
          onChange={(event) => onChange(name, event.target.value)}
        />
      ))}
    </div>
  );
}

/**
 * 받는 사람 값이 있는 Slack/Discord 발송(이전에 만든 캠페인 등)에서만 보이는 경고.
 * 값을 쓰지 않으므로 N명이면 같은 곳에 N번 간다.
 */
export function RecipientNotice({ type, count }: { type?: ChannelType; count: number }) {
  const name = type ? FIXED_DESTINATION[type] : undefined;

  if (!name || count === 0) {
    return null;
  }

  return (
    <p className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
      {name} 채널은 받는 사람 값을 쓰지 않고, 채널에 설정한 곳 하나로 보냅니다.
      {count > 1
        ? ` ${count.toLocaleString()}명이면 같은 곳에 ${count.toLocaleString()}번 보냅니다.`
        : ''}{' '}
      받는 사람을 모두 지우면 1건만 보냅니다.
    </p>
  );
}
