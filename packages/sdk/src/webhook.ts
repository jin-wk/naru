// Webhook 수신 서버에서 쓰는 서명 검증. node:crypto를 쓰므로 Node.js 환경 전용이다.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const WEBHOOK_TIMESTAMP_HEADER = 'x-notifyhub-timestamp';
export const WEBHOOK_SIGNATURE_HEADER = 'x-notifyhub-signature';

/** 이 시간(초)보다 오래됐거나 앞선 요청은 받지 않는다. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

type HeaderValue = string | string[] | undefined;

/** Node의 `req.headers`와 Fetch의 `Headers`를 모두 받는다. */
export type WebhookHeaders = Record<string, HeaderValue> | { get(name: string): string | null };

export interface VerifyWebhookInput {
  /** Webhook을 등록할 때 한 번만 보여준 서명 secret */
  secret: string;
  headers: WebhookHeaders;
  /** JSON으로 파싱하기 전의 요청 본문 문자열. 다시 직렬화한 값은 서명이 달라진다. */
  body: string;
  toleranceSeconds?: number;
  /** 테스트용. 기본은 현재 시각 */
  now?: Date;
}

export interface WebhookEvent {
  id: string;
  type: 'delivery.sent' | 'delivery.failed' | 'campaign.failed';
  createdAt: string;
  data: Record<string, unknown>;
}

export class WebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}

/** HMAC-SHA256(secret, "timestamp.body")의 hex. 서버와 같은 계산이다. */
export function signWebhookPayload(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/** 서명과 시각이 맞으면 true. 예외를 던지지 않는다. */
export function verifyWebhookSignature(input: VerifyWebhookInput): boolean {
  const timestamp = Number(readHeader(input.headers, WEBHOOK_TIMESTAMP_HEADER));
  const received = readHeader(input.headers, WEBHOOK_SIGNATURE_HEADER);

  if (!Number.isInteger(timestamp) || !received) {
    return false;
  }

  const now = (input.now ?? new Date()).getTime() / 1000;

  if (Math.abs(now - timestamp) > (input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS)) {
    return false;
  }

  const expected = Buffer.from(signWebhookPayload(input.secret, timestamp, input.body));
  const actual = Buffer.from(received);

  // 길이가 다르면 timingSafeEqual이 던지므로 먼저 거른다.
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** 검증하고 이벤트를 돌려준다. 서명이 맞지 않으면 `WebhookSignatureError`를 던진다. */
export function parseWebhookEvent(input: VerifyWebhookInput): WebhookEvent {
  if (!verifyWebhookSignature(input)) {
    throw new WebhookSignatureError('Invalid webhook signature or timestamp');
  }

  return JSON.parse(input.body) as WebhookEvent;
}

function readHeader(headers: WebhookHeaders, name: string): string | undefined {
  if (typeof (headers as { get?: unknown }).get === 'function') {
    return (headers as { get(name: string): string | null }).get(name) ?? undefined;
  }

  // Node는 헤더 이름을 소문자로 주지만, 직접 만든 객체는 아닐 수 있다.
  const entry = Object.entries(headers as Record<string, HeaderValue>).find(
    ([key]) => key.toLowerCase() === name,
  );
  const value = entry?.[1];

  return Array.isArray(value) ? value[0] : value;
}
