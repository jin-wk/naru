import { Button, Surface } from './ui';

// packages/shared의 signWebhook과 같은 계산이어야 한다.
const SNIPPET = `import { createHmac, timingSafeEqual } from 'node:crypto';

// rawBody는 JSON으로 파싱하기 전의 요청 본문 문자열입니다.
export function verifyNotifyHub(headers, rawBody) {
  const timestamp = headers['x-notifyhub-timestamp'];
  const expected = createHmac('sha256', process.env.NOTIFYHUB_WEBHOOK_SECRET)
    .update(\`\${timestamp}.\${rawBody}\`)
    .digest('hex');
  const received = Buffer.from(String(headers['x-notifyhub-signature']));

  // 5분이 지난 요청은 받지 않습니다.
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
    return false;
  }

  return received.length === expected.length && timingSafeEqual(received, Buffer.from(expected));
}`;

export function WebhookVerify() {
  return (
    <Surface>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div>
          <h2 className="font-semibold">받은 요청 확인하기</h2>
          <p className="text-sm text-muted">
            서명으로 NotifyHub가 보낸 요청인지 확인합니다. 같은 이벤트가 다시 올 수 있으니 본문의
            id로 중복을 걸러 주세요.
          </p>
        </div>
        <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(SNIPPET)}>
          복사
        </Button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed">{SNIPPET}</pre>
    </Surface>
  );
}
