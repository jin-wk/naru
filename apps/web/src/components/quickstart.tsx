import { useState } from 'react';
import { API_URL } from '../lib/api';
import { useChannels } from '../lib/queries';
import { Button, Segmented, Surface } from './ui';

const LANGUAGES = [
  { value: 'curl', label: 'curl' },
  { value: 'node', label: 'Node.js' },
] as const;

type Language = (typeof LANGUAGES)[number]['value'];

function snippet(language: Language, channelId: string, needsRecipient: boolean) {
  const url = `${API_URL || window.location.origin}/v1/messages`;
  const target = needsRecipient ? { channelId, to: 'user@example.com' } : { channelId };
  const body = JSON.stringify({ text: '첫 알림입니다', targets: [target] });

  if (language === 'curl') {
    return `curl -X POST ${url} \\
  -H "Authorization: Bearer $NOTIFYHUB_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: $(uuidgen)" \\
  -d '${body}'`;
  }

  return `const response = await fetch('${url}', {
  method: 'POST',
  headers: {
    authorization: \`Bearer \${process.env.NOTIFYHUB_API_KEY}\`,
    'content-type': 'application/json',
    'idempotency-key': crypto.randomUUID(), // 재시도할 때는 같은 값을 다시 보낸다
  },
  body: JSON.stringify(${body}),
});`;
}

/** 이 프로젝트의 실제 채널 ID가 들어간 발송 예제. 키는 환경 변수로 둔다. */
export function Quickstart({ projectId }: { projectId: string }) {
  const channels = useChannels(projectId);
  const [language, setLanguage] = useState<Language>('curl');
  const channel = channels.data?.data.find((item) => item.enabled);
  const code = snippet(language, channel?.id ?? '<채널 ID>', channel?.type === 'EMAIL');

  return (
    <Surface>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div>
          <h2 className="font-semibold">서버에서 보내기</h2>
          <p className="text-sm text-muted">
            {channel
              ? `${channel.name} 채널로 보내는 예제입니다.`
              : '채널을 추가하면 ID가 채워집니다.'}
          </p>
        </div>
        <div className="flex gap-2">
          <Segmented label="언어" options={LANGUAGES} value={language} onChange={setLanguage} />
          <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(code)}>
            복사
          </Button>
        </div>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed">{code}</pre>
    </Surface>
  );
}
