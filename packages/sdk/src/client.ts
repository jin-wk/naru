import type { CreateBatchInput, CreateMessageInput, ListMessagesQuery } from '@notifyhub/contracts';
import { NotifyHubConnectionError, NotifyHubError } from './errors.js';
import type { Batch, Message, MessageDetail, Page } from './types.js';

export interface NotifyHubOptions {
  apiKey: string;
  /** API 서버 주소. 예: `https://api.example.com` */
  baseUrl: string;
  /** 시도 한 번의 제한 시간(ms). 기본 10000 */
  timeoutMs?: number;
  /** 일시적인 실패 뒤 다시 보내는 횟수. 기본 2. 0이면 재시도하지 않는다. */
  maxRetries?: number;
  /** 재시도 간격의 시작값(ms). 시도마다 두 배가 되고 절반까지 무작위로 줄인다. 기본 500 */
  retryBaseDelayMs?: number;
  /** 기본은 전역 `fetch`. 다른 구현이나 테스트용 대체품을 넣을 수 있다. */
  fetch?: typeof fetch;
}

/** `scheduledAt`은 ISO 8601 문자열이나 Date로 줄 수 있다. */
export type CreateMessageParams = Omit<CreateMessageInput, 'scheduledAt'> & {
  scheduledAt?: string | Date;
};

/** `scheduledAt`은 ISO 8601 문자열이나 Date로 줄 수 있다. */
export type CreateBatchParams = Omit<CreateBatchInput, 'scheduledAt'> & {
  scheduledAt?: string | Date;
};

/** `excludeBatch`는 대시보드용이라 SDK에서는 쓰지 않는다. `batchId`로 한 Batch의 메시지만 볼 수 있다. */
export type ListMessagesParams = Partial<Omit<ListMessagesQuery, 'excludeBatch'>>;

export interface CreateMessageOptions {
  /** 같은 키로 다시 보내면 첫 응답을 돌려받고 중복 생성되지 않는다. 비우면 호출마다 새로 만든다. */
  idempotencyKey?: string;
}

/** 'all': 네트워크 오류와 5xx도 다시 보낸다. 'rate-limit': 429만 다시 보낸다. */
type RetryPolicy = 'all' | 'rate-limit';

interface RequestOptions {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  retry: RetryPolicy;
}

const MAX_RETRY_WAIT_MS = 30_000;
const MAX_BACKOFF_MS = 8_000;
const RETRYABLE_STATUS = new Set([500, 502, 503, 504]);

export class NotifyHub {
  readonly messages: Messages;
  readonly batches: Batches;

  constructor(options: NotifyHubOptions) {
    if (!options.apiKey) {
      throw new TypeError('apiKey is required');
    }

    const baseUrl = URL.parse(options.baseUrl);

    if (!baseUrl) {
      throw new TypeError('baseUrl must be an absolute URL');
    }

    const transport = new Transport(options, baseUrl);

    this.messages = new Messages(transport);
    this.batches = new Batches(transport);
  }
}

class Messages {
  constructor(private readonly transport: Transport) {}

  /**
   * 발송을 접수한다(202). 실제 발송은 비동기라서, 결과는 `get`이나 Webhook으로 확인한다.
   * Idempotency-Key는 재시도에도 같은 값을 쓰므로 응답을 못 받은 채 다시 보내도 한 번만 만들어진다.
   */
  create(input: CreateMessageParams, options: CreateMessageOptions = {}): Promise<Message> {
    const { scheduledAt, ...rest } = input;

    return this.transport.request<Message>('POST', '/v1/messages', {
      body: {
        ...rest,
        scheduledAt: scheduledAt instanceof Date ? scheduledAt.toISOString() : scheduledAt,
      },
      headers: { 'idempotency-key': options.idempotencyKey ?? crypto.randomUUID() },
      retry: 'all',
    });
  }

  get(messageId: string): Promise<MessageDetail> {
    return this.transport.request('GET', `/v1/messages/${encodeURIComponent(messageId)}`, {
      retry: 'all',
    });
  }

  list(params: ListMessagesParams = {}): Promise<Page<Message>> {
    return this.transport.request('GET', '/v1/messages', { query: params, retry: 'all' });
  }

  /** 최종 실패한 Delivery만 다시 보낸다. 같은 요청을 두 번 보내면 한 라운드가 더 도는 일이 있어 자동 재시도하지 않는다. */
  retry(messageId: string): Promise<MessageDetail> {
    return this.transport.request('POST', `/v1/messages/${encodeURIComponent(messageId)}/retry`, {
      retry: 'rate-limit',
    });
  }

  /** 예약 시각 전의 메시지만 취소할 수 있다. 그 밖에는 `NotifyHubError`(409)다. */
  cancel(messageId: string): Promise<MessageDetail> {
    return this.transport.request('POST', `/v1/messages/${encodeURIComponent(messageId)}/cancel`, {
      retry: 'rate-limit',
    });
  }
}

class Batches {
  constructor(private readonly transport: Transport) {}

  /**
   * 한 채널로 여러 사람에게 보낼 요청을 접수한다(202, 최대 1000명). 받는 사람마다 Message가 하나씩 만들어진다.
   * 받는 사람 중 한 명이라도 검증에 실패하면 전체가 거절된다(`NotifyHubError` 422/400).
   * Idempotency-Key는 재시도에도 같은 값을 쓴다.
   */
  create(input: CreateBatchParams, options: CreateMessageOptions = {}): Promise<Batch> {
    const { scheduledAt, ...rest } = input;

    return this.transport.request<Batch>('POST', '/v1/batches', {
      body: {
        ...rest,
        scheduledAt: scheduledAt instanceof Date ? scheduledAt.toISOString() : scheduledAt,
      },
      headers: { 'idempotency-key': options.idempotencyKey ?? crypto.randomUUID() },
      retry: 'all',
    });
  }

  /** 진행 상황. Message 상태를 세어 계산하므로 호출할 때마다 달라질 수 있다. */
  get(batchId: string): Promise<Batch> {
    return this.transport.request('GET', `/v1/batches/${encodeURIComponent(batchId)}`, {
      retry: 'all',
    });
  }

  /** 예약 시각 전의 Batch만 취소할 수 있다. 그 밖에는 `NotifyHubError`(409)다. */
  cancel(batchId: string): Promise<Batch> {
    return this.transport.request('POST', `/v1/batches/${encodeURIComponent(batchId)}/cancel`, {
      retry: 'rate-limit',
    });
  }
}

class Transport {
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;

  constructor(
    private readonly options: NotifyHubOptions,
    private readonly baseUrl: URL,
  ) {
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.baseDelayMs = options.retryBaseDelayMs ?? 500;
  }

  async request<T>(method: string, path: string, options: RequestOptions): Promise<T> {
    const url = new URL(path, this.baseUrl);

    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }

    for (let attempt = 0; ; attempt++) {
      const canRetry = attempt < this.maxRetries;
      let response: Response;

      try {
        response = await this.fetcher(url, {
          method,
          headers: {
            authorization: `Bearer ${this.options.apiKey}`,
            ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
            ...options.headers,
          },
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        if (canRetry && options.retry === 'all') {
          await sleep(this.backoff(attempt));

          continue;
        }

        const timedOut =
          error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name);

        throw new NotifyHubConnectionError(
          timedOut ? `Request timed out after ${this.timeoutMs}ms` : 'Request failed',
          timedOut,
          { cause: error },
        );
      }

      if (response.ok) {
        return (await response.json()) as T;
      }

      const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
      const retryable =
        response.status === 429 ||
        (options.retry === 'all' && RETRYABLE_STATUS.has(response.status));

      // 서버가 오래 기다리라고 하면 그 시간만큼 붙잡혀 있지 않고 오류로 알린다.
      if (canRetry && retryable && (retryAfterMs ?? 0) <= MAX_RETRY_WAIT_MS) {
        void response.body?.cancel();
        await sleep(retryAfterMs ?? this.backoff(attempt));

        continue;
      }

      throw await toError(response);
    }
  }

  /** 지연이 시도마다 두 배가 되고, 상한을 넘지 않는다. 같은 시각에 몰리지 않도록 절반까지 무작위로 줄인다. */
  private backoff(attempt: number): number {
    const delay = Math.min(this.baseDelayMs * 2 ** attempt, MAX_BACKOFF_MS);

    return delay / 2 + Math.random() * (delay / 2);
  }
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** 초 단위 숫자나 HTTP 날짜를 ms로 바꾼다. 알 수 없으면 undefined. */
function parseRetryAfter(value: string | null): number | undefined {
  if (value === null || value.trim() === '') {
    return undefined;
  }

  const seconds = Number(value);

  if (Number.isFinite(seconds)) {
    return Math.max(0, seconds * 1000);
  }

  const date = Date.parse(value);

  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

async function toError(response: Response): Promise<NotifyHubError> {
  const body: unknown = await response.json().catch(() => null);
  const error = (body as { error?: Record<string, unknown> } | null)?.error;

  return new NotifyHubError(
    response.status,
    typeof error?.code === 'string' ? error.code : 'UNKNOWN',
    typeof error?.message === 'string' ? error.message : `Request failed with ${response.status}`,
    error?.details,
    typeof error?.requestId === 'string' ? error.requestId : undefined,
  );
}
