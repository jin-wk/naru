import { Button } from './ui';

/** 발급 직후 한 번만 볼 수 있는 값(API Key, Webhook secret)을 보여준다. */
export function SecretReveal({
  message,
  value,
  onClose,
}: {
  message: string;
  value: string;
  onClose: () => void;
}) {
  return (
    <div className="space-y-3 rounded-xl border border-warn/30 bg-warn-soft p-4 text-sm">
      <p className="font-semibold text-warn">{message}</p>
      <code className="block break-all rounded-md bg-surface p-3">{value}</code>
      <div className="flex gap-2">
        <Button onClick={() => void navigator.clipboard.writeText(value)}>복사</Button>
        <Button variant="secondary" onClick={onClose}>
          닫기
        </Button>
      </div>
    </div>
  );
}
