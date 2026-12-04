import type { SendMessageResult } from './types.js';

export type HttpOutcome =
  | { kind: 'response'; status: number; headers: Headers; body: unknown }
  | { kind: 'error'; result: Extract<SendMessageResult, { ok: false }> };

export function permanentFailure(
  code: string,
  message: string,
): Extract<SendMessageResult, { ok: false }> {
  return { ok: false, retryable: false, code, message };
}

/**
 * fetch 예외(타임아웃, 네트워크)를 재시도 가능한 실패 결과로 변환한다.
 * 어댑터는 예외를 밖으로 던지지 않고 결과 타입으로만 알린다.
 */
export async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<HttpOutcome> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
    });

    return {
      kind: 'response',
      status: response.status,
      headers: response.headers,
      body: await readBody(response),
    };
  } catch (error) {
    const isTimeout = error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name);

    return {
      kind: 'error',
      result: {
        ok: false,
        retryable: true,
        code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: error instanceof Error ? error.message : 'Request failed',
      },
    };
  }
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** 5xx와 429는 재시도 가능, 그 외 4xx는 영구 실패로 분류한다. */
export function httpFailure(
  provider: string,
  status: number,
  headers: Headers,
  body: unknown,
): Extract<SendMessageResult, { ok: false }> {
  const retryable = status === 429 || status >= 500;
  const retryAfterSeconds = Number(headers.get('retry-after') ?? bodyRetryAfter(body));

  return {
    ok: false,
    retryable,
    code: `${provider}_HTTP_${status}`,
    message: `${provider} responded with HTTP ${status}`,
    rateLimited: status === 429,
    retryAfterMs:
      status === 429 && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? retryAfterSeconds * 1000
        : undefined,
    raw: body,
  };
}

/** Discord는 retry_after, Telegram은 parameters.retry_after(초)에 대기 시간을 담는다. */
function bodyRetryAfter(body: unknown): unknown {
  if (!isRecord(body)) {
    return undefined;
  }

  return isRecord(body.parameters) ? body.parameters.retry_after : body.retry_after;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
