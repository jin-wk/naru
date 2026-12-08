import { WEBHOOK_EVENT_TYPES, type WebhookEventType } from '@notifyhub/contracts';
import { useState } from 'react';
import { ApiError } from '../lib/api';
import { Button, ErrorMessage, TextField } from './ui';

export const EVENT_LABELS: Record<WebhookEventType, string> = {
  'delivery.sent': '발송 성공',
  'delivery.failed': '최종 실패',
  'campaign.failed': '캠페인 실행 실패',
};

const EVENT_HINTS: Record<WebhookEventType, string> = {
  'delivery.sent': '채널로 보내는 데 성공했을 때',
  'delivery.failed': '자동 재시도까지 모두 실패했을 때',
  'campaign.failed': '예정된 캠페인을 보내지 못하고 넘어갔을 때',
};

const URL_ERRORS: Record<string, string> = {
  INVALID_URL: '주소 형식이 올바르지 않습니다. 계정 정보가 들어간 주소는 쓸 수 없습니다.',
  HTTPS_REQUIRED: 'https 주소만 등록할 수 있습니다.',
  BLOCKED_ADDRESS:
    '내부망이나 로컬 주소는 등록할 수 없습니다. 외부에서 접속되는 주소를 넣어 주세요.',
  DNS_FAILED: '도메인을 찾을 수 없습니다. 주소를 확인해 주세요.',
};

/** 서버의 URL 검사 코드는 설명 문구로 바꿔 보여준다. 그 밖의 오류는 그대로 둔다. */
function readable(error: unknown) {
  if (error instanceof ApiError && Array.isArray(error.details)) {
    const [detail] = error.details as { code?: string }[];
    const message = URL_ERRORS[detail?.code ?? ''];

    if (message) {
      return new Error(message);
    }
  }

  return error;
}

export function WebhookForm({
  initial,
  pending,
  error,
  onSubmit,
}: {
  /** 수정할 때의 현재 값. 없으면 새로 등록한다. */
  initial?: { url: string; events: WebhookEventType[] };
  pending: boolean;
  error: unknown;
  onSubmit: (input: { url: string; events: WebhookEventType[] }) => void;
}) {
  const [events, setEvents] = useState<WebhookEventType[]>(
    initial?.events ?? [...WEBHOOK_EVENT_TYPES],
  );

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const url = String(new FormData(event.currentTarget).get('url'));

        onSubmit({ url, events });
      }}
    >
      <TextField
        label="받을 주소"
        name="url"
        type="url"
        required
        maxLength={2000}
        placeholder="https://example.com/notifyhub"
        defaultValue={initial?.url}
      />
      <fieldset className="space-y-2">
        <legend className="mb-1.5 text-sm font-medium">알려줄 결과</legend>
        {WEBHOOK_EVENT_TYPES.map((type) => (
          <label key={type} className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={events.includes(type)}
              onChange={(change) =>
                setEvents(
                  change.target.checked
                    ? [...events, type]
                    : events.filter((item) => item !== type),
                )
              }
            />
            <span>
              <span className="font-medium">{EVENT_LABELS[type]}</span>
              <span className="block text-xs text-muted">{EVENT_HINTS[type]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <ErrorMessage error={readable(error)} />
      <Button type="submit" disabled={pending || events.length === 0}>
        {initial ? '저장' : 'Webhook 등록'}
      </Button>
    </form>
  );
}
