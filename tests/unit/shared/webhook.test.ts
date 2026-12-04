import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import {
  assertWebhookTarget,
  createGuardedLookup,
  isPublicAddress,
  postWebhook,
  signWebhook,
} from '@notifyhub/shared';

describe('signWebhook', () => {
  it('signs "timestamp.body" with HMAC-SHA256', () => {
    // 구현과 독립적으로(Python hmac) 계산한 고정값
    assert.equal(
      signWebhook('secret', 100, '{}'),
      '8e1a45bf4cb0f06fc9070524ebc7719df42e3abca9ada83da0314a32a75bbc62',
    );
    assert.notEqual(signWebhook('secret', 100, '{}'), signWebhook('secret', 101, '{}'));
    assert.notEqual(signWebhook('secret', 100, '{}'), signWebhook('other', 100, '{}'));
  });
});

describe('isPublicAddress', () => {
  it('rejects loopback, private, link-local, CGNAT, multicast and mapped addresses', () => {
    for (const address of [
      '127.0.0.1',
      '0.0.0.0',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.0.1',
      '169.254.169.254',
      '100.64.0.1',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      'fc00::1',
      'fd12::1',
      'fe80::1',
      'fe80::1%en0',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
      'not-an-ip',
    ]) {
      assert.equal(isPublicAddress(address), false, address);
    }
  });

  it('accepts public addresses', () => {
    for (const address of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111']) {
      assert.equal(isPublicAddress(address), true, address);
    }
  });
});

describe('createGuardedLookup', () => {
  const lookup = (addresses: string[], all: boolean) =>
    new Promise<{ error: string | null; result: unknown }>((done) => {
      const guarded = createGuardedLookup((_, callback) =>
        callback(
          null,
          addresses.map((address) => ({ address, family: 4 })),
        ),
      );

      guarded('example.test', { all }, (error, result) =>
        done({ error: error ? (error as Error & { code: string }).code : null, result }),
      );
    });

  it('supports both callback shapes', async () => {
    assert.deepEqual((await lookup(['8.8.8.8'], false)).result, '8.8.8.8');
    assert.deepEqual((await lookup(['8.8.8.8'], true)).result, [{ address: '8.8.8.8', family: 4 }]);
  });

  it('rejects the host when any resolved address is private', async () => {
    assert.equal((await lookup(['8.8.8.8', '10.0.0.1'], true)).error, 'BLOCKED_ADDRESS');
    assert.equal((await lookup([], true)).error, 'DNS_FAILED');
  });
});

describe('webhook requests', () => {
  let server: Server;
  let port: number;
  let connections = 0;

  before(async () => {
    server = createServer((request, response) => {
      response.writeHead(request.url === '/redirect' ? 302 : 200, { location: '/followed' });
      response.end();
    });
    server.on('connection', () => {
      connections += 1;
    });
    await new Promise<void>((done) => server.listen(0, done));
    port = (server.address() as AddressInfo).port;
  });

  after(() => server.close());

  const post = (url: string, allowPrivate: boolean) =>
    postWebhook({ url, allowPrivate, body: '{}', headers: {}, timeoutMs: 2000 });

  it('never connects to private targets unless allowed', async () => {
    const cases = [
      [`http://localhost:${port}`, 'HTTPS_REQUIRED'],
      [`https://127.0.0.1:${port}`, 'BLOCKED_ADDRESS'],
      [`https://2130706433:${port}`, 'BLOCKED_ADDRESS'],
      [`https://[::1]:${port}`, 'BLOCKED_ADDRESS'],
      // 이름 조회를 거치는 경우: 연결 직전의 조회에서 막힌다
      [`https://localhost:${port}`, 'BLOCKED_ADDRESS'],
      ['ftp://example.com', 'INVALID_URL'],
      ['https://user:pw@example.com', 'INVALID_URL'],
    ] as const;

    for (const [url, code] of cases) {
      const result = await post(url, false);
      assert.equal(!result.ok && result.code, code, url);
    }

    assert.equal(connections, 0);
    await assert.rejects(assertWebhookTarget(`https://localhost:${port}`, { allowPrivate: false }));
  });

  it('treats 2xx as success and does not follow redirects', async () => {
    assert.deepEqual(await post(`http://localhost:${port}/ok`, true), { ok: true, status: 200 });
    const before = connections;
    const redirected = await post(`http://localhost:${port}/redirect`, true);

    assert.equal(!redirected.ok && redirected.code, 'HTTP_302');
    assert.equal(connections, before + 1);
  });
});
