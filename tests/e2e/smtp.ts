// SMTP 이메일 채널 시나리오. 가짜 SMTP 서버로 API 등록부터 Worker 발송까지 확인한다.
import assert from 'node:assert/strict';
import { type AddressInfo, createServer, type Socket } from 'node:net';
import type { Harness } from './harness.ts';

function fakeSmtp() {
  const mails: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    let data: string[] | null = null;
    let buffer = '';
    const reply = (line: string) => socket.write(`${line}\r\n`);

    reply('220 fake ready');
    socket.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\r\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (data) {
          if (line === '.') {
            mails.push(data.join('\n'));
            data = null;
            reply('250 queued');
          } else {
            data.push(line);
          }
        } else if (line.startsWith('EHLO')) {
          reply('250-fake');
          reply('250 AUTH PLAIN');
        } else if (line.startsWith('AUTH')) {
          reply('235 ok');
        } else if (line === 'DATA') {
          data = [];
          reply('354 go');
        } else {
          reply(line === 'QUIT' ? '221 bye' : '250 ok');
        }
      }
    });
  });

  return {
    mails,
    listen: () =>
      new Promise<number>((done) =>
        server.listen(0, '127.0.0.1', () => done((server.address() as AddressInfo).port)),
      ),
    close: () => {
      for (const socket of sockets) {
        socket.destroy();
      }

      server.close();
    },
  };
}

export async function smtpScenarios(
  h: Pick<Harness, 'call' | 'check' | 'request' | 'startApi' | 'startWorker' | 'stop' | 'until'>,
) {
  const smtp = fakeSmtp();
  const port = await smtp.listen();
  const worker = await h.startWorker();
  const project = await h.call('/v1/projects', { body: { name: 'smtp' } });
  const key = (await h.call(`/v1/projects/${project.id}/api-keys`, { body: { name: 's' } })).key;
  const credentials = { username: 'user', password: 'secret' };
  const config = { provider: 'smtp', host: '127.0.0.1', port, from: 'noreply@example.com' };
  const body = { projectId: project.id, type: 'EMAIL', name: 'smtp', credentials, config };

  const channel = await h.call('/v1/channels', { body });
  const sent = await h.call('/v1/messages', {
    token: key,
    body: { text: 'over smtp', targets: [{ channelId: channel.id, to: 'kim@example.com' }] },
  });
  const done = await h.until('smtp delivery', async () => {
    const message = await h.call(`/v1/messages/${sent.id}`, { token: key });

    return message.status === 'COMPLETED' && message;
  });
  assert.equal(done.deliveries[0].providerMessageId, `<${done.deliveries[0].id}@example.com>`);
  assert.equal(smtp.mails.length, 1);
  h.check('smtp send', 'delivered through the worker');

  const patch = (id: string, value: unknown) =>
    h.request(`/v1/channels/${id}`, { method: 'PATCH', body: value });
  const renamed = await patch(channel.id, { name: 'smtp-renamed', config });
  assert.equal(renamed.status, 200);
  assert.deepEqual(renamed.body.config, config);
  // 방식을 바꾸려면 자격 증명도 함께 바꿔야 한다
  assert.equal((await patch(channel.id, { config: { from: config.from } })).status, 400);

  // SMTP 추가 전에 만든 형태(provider 없음)의 Email 채널도 계속 수정할 수 있다
  const resend = await h.call('/v1/channels', {
    body: {
      ...body,
      name: 'resend',
      credentials: { apiKey: 're_x' },
      config: { from: config.from },
    },
  });
  assert.equal((await patch(resend.id, { config: { from: 'a@example.com' } })).status, 200);
  h.check('smtp channel update', 'config kept; switching needs new credentials');

  const strict = await h.startApi({ ALLOW_PRIVATE_SMTP_HOSTS: 'false' }, '3044');

  for (const target of [
    { host: '127.0.0.1', port: 587 },
    { host: 'localhost', port: 587 },
    { host: 'smtp.example.com', port: 25 },
  ]) {
    const rejected = await h.request('/v1/channels', {
      base: strict.url,
      body: { ...body, name: 'blocked', config: { ...config, ...target } },
    });
    assert.equal(rejected.status, 400, JSON.stringify(target));
  }

  h.check('smtp guard', 'private hosts and other ports rejected');

  await h.stop(strict.child);
  await h.stop(worker);
  smtp.close();
}
