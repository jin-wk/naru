import { renderTemplate } from '@notifyhub/shared/template';
import { useState } from 'react';
import { TextField } from './ui';

export function useVariables() {
  const [values, setValues] = useState<Record<string, string>>({});
  const setValue = (name: string, value: string) =>
    setValues((current) => ({ ...current, [name]: value }));

  return [values, setValue] as const;
}

export function VariableFields({
  names,
  values,
  onChange,
  required = true,
}: {
  names: string[];
  values: Record<string, string>;
  onChange: (name: string, value: string) => void;
  required?: boolean;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {names.map((name) => (
        <TextField
          key={name}
          label={`변수 ${name}`}
          name={`var-${name}`}
          required={required}
          maxLength={2000}
          value={values[name] ?? ''}
          onChange={(event) => onChange(name, event.target.value)}
        />
      ))}
    </div>
  );
}

export const readVariables = (data: FormData, names: string[]) =>
  Object.fromEntries(names.map((name) => [name, String(data.get(`var-${name}`) ?? '')]));

/** 서버와 같은 치환 함수를 쓴다. 아직 입력하지 않은 변수는 {{이름}} 그대로 보여준다. */
export function TemplatePreview({
  subject,
  body,
  values,
}: {
  subject: string | null;
  body: string;
  values: Record<string, string>;
}) {
  const filled = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ''));
  const placeholders = renderTemplate({ subject, body }, filled);
  const rendered = placeholders.ok
    ? placeholders
    : renderTemplate(
        { subject, body },
        {
          ...Object.fromEntries(placeholders.missing.map((name) => [name, `{{${name}}}`])),
          ...filled,
        },
      );

  if (!rendered.ok) {
    return null;
  }

  return (
    <div className="space-y-1 rounded-lg border border-dashed border-line bg-canvas p-4 text-sm">
      <p className="text-xs text-muted">미리보기</p>
      {rendered.subject && <p className="font-semibold">{rendered.subject}</p>}
      <p className="whitespace-pre-wrap break-words">{rendered.body}</p>
    </div>
  );
}
