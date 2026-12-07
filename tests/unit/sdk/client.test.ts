import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { NotifyHub, NotifyHubConnectionError, NotifyHubError } from '@notifyhub/sdk';

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  delayMs?: number;
}

let server: Server;
let baseUrl: string;
let recorded: Recorded[];
let replies: Reply[];

before(async () => {
  server = createServer((request, response) => {
    let body = '';

    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      recorded.push({
        method: request.method ?? '',
        url: request.url ?? '',
        headers: request.headers,
        body,
      });
      const reply = replies.shift() ?? { status: 200, body: {} };

      setTimeout(() => {
        response.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
        response.end(JSON.stringify(reply.body ?? {}));
      }, reply.delayMs ?? 0);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  recorded = [];
  replies = [];
});

const client = (options: Partial<ConstructorParameters<typeof NotifyHub>[0]> = {}) =>
  new NotifyHub({ apiKey: 'nh_live_test', baseUrl, retryBaseDelayMs: 1, ...options });

const target = { channelId: 'ch_1' };

describe('messages.create', () => {
  it('sends the key as a Bearer token and returns the accepted message', async () => {
    replies.push({ status: 202, body: { id: 'msg_1', status: 'PENDING' } });

    const message = await client().messages.create({ text: '안녕', targets: [target] });

    assert.equal(message.id, 'msg_1');
    assert.equal(recorded[0]?.method, 'POST');
    assert.equal(recorded[0]?.url, '/v1/messages');
    assert.equal(recorded[0]?.headers.authorization, 'Bearer nh_live_test');
    assert.deepEqual(JSON.parse(recorded[0]?.body ?? ''), { text: '안녕', targets: [target] });
  });

  it('creates an Idempotency-Key per call unless one is given', async () => {
    const sdk = client();

    await sdk.messages.create({ text: 'a', targets: [target] });
    await sdk.messages.create({ text: 'a', targets: [target] });
    await sdk.messages.create({ text: 'a', targets: [target] }, { idempotencyKey: 'order-1024' });

    const [first, second, third] = recorded.map((item) => item.headers['idempotency-key']);

    assert.ok(first && second && first !== second);
    assert.equal(third, 'order-1024');
  });

  it('serializes a Date schedule as an ISO string', async () => {
    const at = new Date('2026-12-08T00:00:00.000Z');

    await client().messages.create({ text: 'a', targets: [target], scheduledAt: at });

    assert.equal(JSON.parse(recorded[0]?.body ?? '').scheduledAt, '2026-12-08T00:00:00.000Z');
  });

  it('retries 5xx with the same Idempotency-Key', async () => {
    replies.push({ status: 503 }, { status: 502 }, { status: 202, body: { id: 'msg_1' } });

    const message = await client().messages.create({ text: 'a', targets: [target] });
    const keys = new Set(recorded.map((item) => item.headers['idempotency-key']));

    assert.equal(message.id, 'msg_1');
    assert.equal(recorded.length, 3);
    assert.equal(keys.size, 1);
  });

  it('gives up after maxRetries and throws the last error', async () => {
    replies.push(
      {
        status: 500,
        body: { error: { code: 'INTERNAL_ERROR', message: 'boom', requestId: 'r1' } },
      },
      { status: 500 },
      { status: 500 },
    );

    await assert.rejects(
      client({ maxRetries: 2 }).messages.create({ text: 'a', targets: [target] }),
      (error: unknown) => error instanceof NotifyHubError && error.status === 500,
    );
    assert.equal(recorded.length, 3);
  });

  it('does not retry a 4xx and exposes the API error', async () => {
    replies.push({
      status: 422,
      body: {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'bad',
          details: [{ path: ['text'] }],
          requestId: 'req_9',
        },
      },
    });

    await assert.rejects(
      client().messages.create({ text: 'a', targets: [target] }),
      (error: unknown) => {
        assert.ok(error instanceof NotifyHubError);
        assert.equal(error.status, 422);
        assert.equal(error.code, 'VALIDATION_FAILED');
        assert.equal(error.requestId, 'req_9');
        assert.deepEqual(error.details, [{ path: ['text'] }]);

        return true;
      },
    );
    assert.equal(recorded.length, 1);
  });

  it('honors Retry-After on 429', async () => {
    replies.push(
      { status: 429, headers: { 'retry-after': '1' } },
      { status: 202, body: { id: 'm' } },
    );

    const startedAt = Date.now();

    await client().messages.create({ text: 'a', targets: [target] });

    assert.ok(Date.now() - startedAt >= 950, 'waited for Retry-After');
    assert.equal(recorded.length, 2);
  });

  it('does not wait for a Retry-After longer than 30 seconds', async () => {
    replies.push({ status: 429, headers: { 'retry-after': '120' } });

    await assert.rejects(
      client().messages.create({ text: 'a', targets: [target] }),
      (error: unknown) => error instanceof NotifyHubError && error.status === 429,
    );
    assert.equal(recorded.length, 1);
  });

  it('reports a timeout as a connection error after retrying', async () => {
    replies.push({ status: 202, delayMs: 200 }, { status: 202, delayMs: 200 });

    await assert.rejects(
      client({ timeoutMs: 30, maxRetries: 1 }).messages.create({ text: 'a', targets: [target] }),
      (error: unknown) => error instanceof NotifyHubConnectionError && error.timedOut,
    );
    assert.equal(recorded.length, 2);
  });
});

describe('messages.get / list', () => {
  it('encodes the id and builds the query string without undefined values', async () => {
    await client().messages.get('a/b');
    await client().messages.list({ limit: 5, state: 'failed', cursor: undefined });

    assert.equal(recorded[0]?.url, '/v1/messages/a%2Fb');
    assert.equal(recorded[1]?.url, '/v1/messages?limit=5&state=failed');
  });

  it('retries a GET on 5xx', async () => {
    replies.push({ status: 500 }, { status: 200, body: { data: [], nextCursor: null } });

    const page = await client().messages.list();

    assert.deepEqual(page, { data: [], nextCursor: null });
    assert.equal(recorded.length, 2);
  });
});

describe('messages.retry / cancel', () => {
  it('does not retry a 5xx, because repeating the call could do the work twice', async () => {
    replies.push({ status: 500 });

    await assert.rejects(client().messages.retry('msg_1'), NotifyHubError);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]?.url, '/v1/messages/msg_1/retry');
  });

  it('does not retry a dropped connection', async () => {
    replies.push({ status: 200, delayMs: 200 });

    await assert.rejects(
      client({ timeoutMs: 30 }).messages.cancel('msg_1'),
      NotifyHubConnectionError,
    );
    assert.equal(recorded.length, 1);
  });

  it('still waits out a 429, since the request was not processed', async () => {
    replies.push(
      { status: 429, headers: { 'retry-after': '0' } },
      { status: 200, body: { id: 'msg_1' } },
    );

    const message = await client().messages.cancel('msg_1');

    assert.equal(message.id, 'msg_1');
    assert.equal(recorded.length, 2);
  });
});

describe('batches', () => {
  const recipients = [{ to: 'a@example.com' }, { to: 'b@example.com' }];

  it('creates with a reused Idempotency-Key across retries and converts a Date', async () => {
    replies = [{ status: 503 }, { status: 202, body: { id: 'bat_1', total: 2 } }];
    const at = new Date(Date.now() + 3_600_000);

    const batch = await client({ retryBaseDelayMs: 1 }).batches.create({
      channelId: 'ch_1',
      text: 'hi',
      recipients,
      scheduledAt: at,
    });

    assert.equal(batch.id, 'bat_1');
    assert.equal(recorded.length, 2);
    assert.equal(recorded[0]?.url, '/v1/batches');
    assert.equal(recorded[0]?.headers['idempotency-key'], recorded[1]?.headers['idempotency-key']);
    assert.equal(JSON.parse(recorded[1]?.body ?? '{}').scheduledAt, at.toISOString());
  });

  it('retries a cancel only on 429', async () => {
    replies = [{ status: 503, body: { error: { code: 'X', message: 'm' } } }];

    await assert.rejects(client().batches.cancel('bat 1'), NotifyHubError);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]?.url, '/v1/batches/bat%201/cancel');
  });

  it('gets progress', async () => {
    replies = [{ status: 200, body: { id: 'bat_1', status: 'PROCESSING' } }];

    assert.equal((await client().batches.get('bat_1')).status, 'PROCESSING');
    assert.equal(recorded[0]?.method, 'GET');
  });
});

describe('constructor', () => {
  it('rejects a missing key and a relative base URL', () => {
    assert.throws(() => new NotifyHub({ apiKey: '', baseUrl }), TypeError);
    assert.throws(() => new NotifyHub({ apiKey: 'k', baseUrl: '/v1' }), TypeError);
  });
});
