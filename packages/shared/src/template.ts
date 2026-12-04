// 템플릿 치환. 브라우저(미리보기)에서도 가져다 쓰므로 Node 전용 모듈을 import하지 않는다.

/** `{{ name }}` 만 변수로 본다. 그 밖의 중괄호는 글자 그대로 둔다. */
const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

export function extractVariables(...texts: (string | null | undefined)[]): string[] {
  const names = texts.flatMap((text) =>
    [...(text ?? '').matchAll(PLACEHOLDER)].map((match) => match[1] as string),
  );

  return [...new Set(names)];
}

export interface TemplateContent {
  subject?: string | null;
  body: string;
}

export type RenderResult =
  | { ok: true; subject: string | null; body: string }
  | { ok: false; missing: string[] };

/**
 * 한 번만 치환하므로 값에 들어 있는 `{{x}}`는 다시 해석하지 않는다.
 * 값이 없는 변수는 모두 모아서 알린다. 모든 Provider가 일반 텍스트를 받으므로 이스케이프하지 않는다.
 */
export function renderTemplate(
  { subject, body }: TemplateContent,
  variables: Record<string, string>,
): RenderResult {
  // "constructor" 같은 이름이 객체의 기본 속성으로 채워지지 않게 자기 속성만 인정한다.
  const missing = extractVariables(subject, body).filter((name) => !Object.hasOwn(variables, name));

  if (missing.length > 0) {
    return { ok: false, missing };
  }

  const fill = (text: string) =>
    text.replace(PLACEHOLDER, (_, name: string) => variables[name] as string);

  return { ok: true, subject: subject ? fill(subject) : null, body: fill(body) };
}
