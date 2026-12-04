import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { DiscordProvider } from './discord.provider.js';
import { EmailProvider } from './email.provider.js';
import { SlackProvider } from './slack.provider.js';
import { TelegramProvider } from './telegram.provider.js';
import type { SendMessageInput } from './types.js';

interface Recorded {
  url: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
}

let server: Server;
let baseUrl: string;
const recorded: Recorded[] = [];
let respond: (status: number, body: unknown, headers?: Record<string, string>) => void;
let nextReply: {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  delayMs?: number;
};

before(async () => {
  server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk;
    });
    request.on('end', () => {
      recorded.push({
        url: request.url ?? '',
        headers: request.headers,
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
      });

      const reply = nextReply;
      setTimeout(() => {
        response.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
        response.end(JSON.stringify(reply.body));
      }, reply.delayMs ?? 0);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  respond = (status, body, headers) => {
    nextReply = { status, body, headers };
  };
});

after(() => {
  server.close();
});

function input(overrides: Partial<SendMessageInput> = {}): SendMessageInput {
  return {
    deliveryId: 'dlv_1',
    channelType: 'EMAIL',
    credentials: {},
    config: {},
    to: [],
    content: { subject: 'Hi', text: 'Body' },
    signal: AbortSignal.timeout(2000),
    ...overrides,
  };
}

test('email: sends with bearer auth and deliveryId as Idempotency-Key', async () => {
  respond(200, { id: 'email_1' });

  const result = await new EmailProvider({ baseUrl }).send(
    input({ credentials: { apiKey: 're_key' }, config: { from: 'a@b.com' }, to: ['c@d.com'] }),
  );
  const request = recorded.at(-1);

  assert.deepEqual(result, { ok: true, providerMessageId: 'email_1' });
  assert.equal(request?.url, '/emails');
  assert.equal(request?.headers.authorization, 'Bearer re_key');
  assert.equal(request?.headers['idempotency-key'], 'dlv_1');
  assert.deepEqual(request?.body.to, ['c@d.com']);
});

test('email: missing recipient and bad config are permanent failures without a request', async () => {
  const before = recorded.length;
  const provider = new EmailProvider({ baseUrl });

  const noRecipient = await provider.send(
    input({ credentials: { apiKey: 'k' }, config: { from: 'a@b.com' } }),
  );
  const noConfig = await provider.send(input({ to: ['c@d.com'] }));

  assert.equal(noRecipient.ok === false && noRecipient.code, 'MISSING_RECIPIENT');
  assert.equal(noRecipient.ok === false && noRecipient.retryable, false);
  assert.equal(noConfig.ok === false && noConfig.code, 'INVALID_CHANNEL_CONFIG');
  assert.equal(recorded.length, before);
});

test('http classification: 401/400 permanent, 500 retryable, 429 retryable with Retry-After', async () => {
  const provider = new EmailProvider({ baseUrl });
  const valid = input({
    credentials: { apiKey: 'k' },
    config: { from: 'a@b.com' },
    to: ['c@d.com'],
  });

  respond(401, { message: 'bad key' });
  const unauthorized = await provider.send(valid);
  respond(500, { message: 'boom' });
  const serverError = await provider.send(valid);
  respond(429, { message: 'slow down' }, { 'retry-after': '3' });
  const limited = await provider.send(valid);

  assert.deepEqual(
    [unauthorized, serverError, limited].map((r) => !r.ok && [r.code, r.retryable, r.retryAfterMs]),
    [
      ['RESEND_HTTP_401', false, undefined],
      ['RESEND_HTTP_500', true, undefined],
      ['RESEND_HTTP_429', true, 3000],
    ],
  );
  assert.deepEqual(
    [serverError, limited].map((r) => !r.ok && r.rateLimited),
    [false, true],
  );
});

test('telegram: uses recipient as chat_id and returns message_id', async () => {
  respond(200, { ok: true, result: { message_id: 42 } });

  const result = await new TelegramProvider({ baseUrl }).send(
    input({ channelType: 'TELEGRAM', credentials: { botToken: '1:abc' }, to: ['777'] }),
  );
  const request = recorded.at(-1);

  assert.deepEqual(result, { ok: true, providerMessageId: '42' });
  assert.equal(request?.url, '/bot1:abc/sendMessage');
  assert.equal(request?.body.chat_id, '777');
});

test('telegram: falls back to config.chatId, fails permanently without any chat id', async () => {
  respond(200, { ok: true, result: { message_id: 1 } });
  const provider = new TelegramProvider({ baseUrl });

  const withConfig = await provider.send(
    input({ credentials: { botToken: 't' }, config: { chatId: '9' } }),
  );
  const without = await provider.send(input({ credentials: { botToken: 't' } }));

  assert.equal(withConfig.ok, true);
  assert.equal(recorded.at(-1)?.body.chat_id, '9');
  assert.equal(without.ok === false && without.code, 'MISSING_RECIPIENT');
});

test('slack bot: HTTP 200 with ok=false is classified by the error field', async () => {
  const provider = new SlackProvider({ baseUrl });
  const bot = input({ credentials: { botToken: 'xoxb' }, config: { channel: 'C1' } });

  respond(200, { ok: true, ts: '1.2' });
  const success = await provider.send(bot);
  respond(200, { ok: false, error: 'channel_not_found' });
  const permanent = await provider.send(bot);
  respond(200, { ok: false, error: 'ratelimited' });
  const retryable = await provider.send(bot);

  assert.deepEqual(success, { ok: true, providerMessageId: '1.2' });
  assert.deepEqual(
    [permanent, retryable].map((r) => !r.ok && [r.code, r.retryable]),
    [
      ['SLACK_CHANNEL_NOT_FOUND', false],
      ['SLACK_RATELIMITED', true],
    ],
  );
  assert.equal(!retryable.ok && retryable.rateLimited, true);
});

test('discord bot: authenticates with the Bot scheme and posts to the channel', async () => {
  respond(200, { id: 'm1' });

  const result = await new DiscordProvider({ baseUrl }).send(
    input({ credentials: { botToken: 'tok' }, config: { channelId: '55' } }),
  );
  const request = recorded.at(-1);

  assert.deepEqual(result, { ok: true, providerMessageId: 'm1' });
  assert.equal(request?.url, '/channels/55/messages');
  assert.equal(request?.headers.authorization, 'Bot tok');
});

test('network failure and timeout are retryable with distinct codes', async () => {
  const provider = new TelegramProvider({ baseUrl: 'http://127.0.0.1:1' });
  const refused = await provider.send(input({ credentials: { botToken: 't' }, to: ['1'] }));

  nextReply = { status: 200, body: {}, delayMs: 500 };
  const timedOut = await new TelegramProvider({ baseUrl }).send(
    input({ credentials: { botToken: 't' }, to: ['1'], signal: AbortSignal.timeout(100) }),
  );

  assert.deepEqual(
    [refused.ok, !refused.ok && refused.code, !refused.ok && refused.retryable],
    [false, 'NETWORK_ERROR', true],
  );
  assert.deepEqual(
    [timedOut.ok, !timedOut.ok && timedOut.code, !timedOut.ok && timedOut.retryable],
    [false, 'TIMEOUT', true],
  );
});

test('429: 본문의 retry_after(Telegram, Discord)도 대기 시간으로 해석한다', async () => {
  const telegram = new TelegramProvider({ baseUrl });
  respond(429, { ok: false, parameters: { retry_after: 7 } });

  const fromTelegram = await telegram.send(
    input({ channelType: 'TELEGRAM', credentials: { botToken: 't' }, config: { chatId: '1' } }),
  );

  respond(429, { retry_after: 1.5 });

  const fromDiscord = await new DiscordProvider({ baseUrl }).send(
    input({ channelType: 'DISCORD', credentials: { webhookUrl: `${baseUrl}/hook` } }),
  );

  assert.equal(!fromTelegram.ok && fromTelegram.retryAfterMs, 7000);
  assert.equal(!fromDiscord.ok && fromDiscord.retryAfterMs, 1500);
});
