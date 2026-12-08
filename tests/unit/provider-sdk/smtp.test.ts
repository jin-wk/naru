import assert from 'node:assert/strict';
import { type AddressInfo, createServer, type Socket } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { EmailProvider, type SendMessageInput } from '@naru/provider-sdk';

/** 받는 주소와 비밀번호에 따라 다르게 답하는 평문 SMTP 서버 */
const received: string[] = [];
const sockets = new Set<Socket>();

const server = createServer((socket) => {
  sockets.add(socket);
  socket.on('error', () => {});
  let data: string[] | null = null;
  let buffer = '';
  const reply = (line: string) => socket.write(`${line}\r\n`);

  reply('220 fake ready');
  socket.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split('\r\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (data) {
        if (line === '.') {
          received.push(data.join('\n'));
          data = null;
          reply('250 queued');
        } else {
          data.push(line);
        }

        continue;
      }

      if (line.startsWith('EHLO')) {
        reply('250-fake');
        reply('250 AUTH PLAIN');
      } else if (line.startsWith('AUTH PLAIN')) {
        const password = Buffer.from(line.split(' ')[2] ?? '', 'base64')
          .toString()
          .split('\0')[2];
        reply(password === 'wrong' ? '535 bad credentials' : '235 ok');
      } else if (line.startsWith('RCPT') && line.includes('busy@')) {
        reply('451 try later');
      } else if (line.startsWith('RCPT') && line.includes('nobody@')) {
        reply('550 no such user');
      } else if (line.startsWith('RCPT') && line.includes('silent@')) {
        // 답하지 않는다
      } else if (line === 'DATA') {
        data = [];
        reply('354 go');
      } else if (line === 'QUIT') {
        reply('221 bye');
      } else {
        reply('250 ok');
      }
    }
  });
});

let port = 0;

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});

after(() => {
  for (const socket of sockets) {
    socket.destroy();
  }

  server.close();
});

const input = (over: Partial<SendMessageInput> = {}): SendMessageInput => ({
  deliveryId: 'dlv_smtp',
  channelType: 'EMAIL',
  credentials: { username: 'user', password: 'secret' },
  config: { provider: 'smtp', host: '127.0.0.1', port, from: 'Naru <noreply@example.com>' },
  to: ['kim@example.com'],
  content: { subject: 'hello', text: 'body' },
  signal: AbortSignal.timeout(5000),
  ...over,
});

const local = new EmailProvider({ allowPrivateSmtpHosts: true });

const failure = async (provider: EmailProvider, value: SendMessageInput) => {
  const result = await provider.send(value);
  assert.ok(!result.ok, 'expected a failure');

  return [result.code, result.retryable];
};

describe('SMTP email', () => {
  it('sends with a Message-ID derived from the delivery', async () => {
    const result = await local.send(input());

    assert.deepEqual(result, { ok: true, providerMessageId: '<dlv_smtp@example.com>' });
    assert.match(received.at(-1) ?? '', /^To: kim@example\.com$/m);
    assert.match(received.at(-1) ?? '', /^Message-ID: <dlv_smtp@example\.com>$/m);
  });

  it('retries temporary errors and gives up on permanent ones', async () => {
    assert.deepEqual(await failure(local, input({ to: ['busy@example.com'] })), ['SMTP_451', true]);
    assert.deepEqual(await failure(local, input({ to: ['nobody@example.com'] })), [
      'SMTP_550',
      false,
    ]);
    assert.deepEqual(
      await failure(local, input({ credentials: { username: 'user', password: 'wrong' } })),
      ['SMTP_AUTH_FAILED', false],
    );
  });

  it('stops at the send timeout', async () => {
    const value = input({ to: ['silent@example.com'], signal: AbortSignal.timeout(200) });

    assert.deepEqual(await failure(local, value), ['TIMEOUT', true]);
  });

  it('refuses private hosts and other ports by default', async () => {
    const config = { provider: 'smtp', from: 'a@example.com' };
    const guarded = new EmailProvider();

    for (const target of [
      { host: '127.0.0.1', port: 587 },
      { host: 'localhost', port: 587 },
      { host: '10.0.0.5', port: 465 },
      { host: 'smtp.example.com', port: 25 },
    ]) {
      const value = input({ config: { ...config, ...target } });

      assert.deepEqual(await failure(guarded, value), ['SMTP_BLOCKED_TARGET', false]);
    }
  });
});
