// API 요청 한도 시나리오. reliability.ts가 만든 실행 환경(h)을 받아 쓴다.
// 기존 시나리오가 한도에 걸리지 않도록 기본 API는 한도를 크게 올려 두었고, 여기서는 낮은 한도의 API를 따로 띄운다.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { Naru, NaruError } from '@naru/sdk';
import type { Harness } from './harness.ts';

// 쓰기 초당 1건, 버킷 2개: 처음 두 요청은 통과하고 세 번째는 약 1초를 기다려야 한다.
const LIMITS = {
  API_RATE_LIMIT_WRITE_PER_SEC: '1',
  API_RATE_LIMIT_READ_PER_SEC: '1',
  API_RATE_LIMIT_BATCH_PER_SEC: '0.5',
  API_RATE_LIMIT_BURST_SECONDS: '2',
};

export async function rateLimitScenarios(
  h: Pick<
    Harness,
    'call' | 'check' | 'prisma' | 'sink' | 'startApi' | 'startWorker' | 'stop' | 'until'
  >,
) {
  const worker = await h.startWorker();
  const project = await h.call('/v1/projects', { body: { name: 'rate-limit' } });
  const newKey = async (name: string) =>
    (await h.call(`/v1/projects/${project.id}/api-keys`, { body: { name } })).key;
  const [keyA, keyB, keyC, keyD] = await Promise.all(['a', 'b', 'c', 'd'].map(newKey));
  const channelId = (
    await h.call('/v1/channels', {
      body: {
        projectId: project.id,
        type: 'SLACK',
        name: 'rate-limit',
        credentials: { webhookUrl: `${h.sink}/slack/ok/rate-limit` },
      },
    })
  ).id;
  const batchChannelId = (
    await h.call('/v1/channels', {
      body: {
        projectId: project.id,
        type: 'TELEGRAM',
        name: 'rate-limit-batch',
        credentials: { botToken: 'rl' },
        config: { chatId: 'c' },
      },
    })
  ).id;
  const api = await h.startApi(LIMITS, '3044');
  const messages = () => h.prisma.message.count({ where: { projectId: project.id } });

  // 헤더까지 봐야 해서 직접 호출한다.
  const raw = async (
    token: string,
    path: string,
    { body, key, base = api.url }: { body?: unknown; key?: string; base?: string } = {},
  ) => {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(key ? { 'idempotency-key': key } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();

    return {
      status: response.status,
      headers: response.headers,
      body: text ? JSON.parse(text) : null,
    };
  };
  const post = (token: string, text: string, key?: string) =>
    raw(token, '/v1/messages', { body: { text, targets: [{ channelId }] }, key });

  // 1. 버킷이 비면 429와 Retry-After를 돌려준다.
  const first = await post(keyA, 'a1', 'rl-1');
  const second = await post(keyA, 'a2', 'rl-2');
  const before = await messages();
  const limited = await post(keyA, 'a3', 'rl-3');

  assert.deepEqual([first.status, second.status, limited.status], [202, 202, 429]);
  assert.equal(limited.body.error.code, 'RATE_LIMITED');
  assert.equal(limited.body.error.details.retryAfterSeconds, 1);
  assert.equal(limited.headers.get('retry-after'), '1');
  assert.equal(limited.headers.get('x-ratelimit-limit'), '2');
  assert.equal(limited.headers.get('x-ratelimit-remaining'), '0');
  assert.equal(first.headers.get('x-ratelimit-remaining'), '1');
  h.check('api rate limit', '202, 202, then 429 RATE_LIMITED with Retry-After: 1');

  // 2. 거절된 요청은 아무것도 저장하지 않는다.
  assert.equal(await messages(), before);
  h.check('rate limit side effects', 'a rejected request created no message');

  // 3. 읽기와 쓰기는 따로 센다. 다른 API Key도 영향을 받지 않는다.
  const read = await raw(keyA, `/v1/messages/${first.body.id}`);
  const other = await post(keyB, 'b1');

  assert.equal(read.status, 200);
  assert.equal(other.status, 202);
  h.check(
    'rate limit buckets',
    'reads and other API keys are not affected by an empty write bucket',
  );

  // 4. 기다리면 같은 Idempotency-Key로 정상 처리된다. 429가 응답으로 저장되지 않았다는 뜻이다.
  await sleep(1100);
  const retried = await post(keyA, 'a3', 'rl-3');

  assert.equal(retried.status, 202);
  assert.equal(await messages(), before + 2);
  h.check(
    'rate limit recovery',
    'the same Idempotency-Key succeeded after Retry-After, one message created',
  );

  // 4-1. 대량 발송은 따로 센다. 쓰기 버킷이 비어 있어도 첫 요청은 통과하고, 바로 다음은 429다.
  const batchBody = { channelId: batchChannelId, text: 'batch', recipients: [{ to: 'rl-batch' }] };
  const batchFirst = await raw(keyB, '/v1/batches', { body: batchBody });
  const batchSecond = await raw(keyB, '/v1/batches', { body: batchBody });

  assert.deepEqual([batchFirst.status, batchSecond.status], [202, 429]);
  assert.equal(batchSecond.headers.get('x-ratelimit-limit'), '1');
  assert.equal(batchSecond.headers.get('retry-after'), '2');
  await h.until(
    'rate-limit batch expanded',
    async () =>
      (await h.prisma.batch.findUnique({ where: { id: batchFirst.body.id } }))?.expandedCount === 1,
  );
  h.check('batch rate limit', 'batches have their own bucket: 202 then 429 with Retry-After: 2');

  // 5. 인증이 먼저다. 잘못된 키는 한도를 쓰지 않고 401이다.
  const unauthorized = await raw('nr_live_bad_key', '/v1/messages', {
    body: { text: 'x', targets: [{ channelId }] },
  });

  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('x-ratelimit-limit'), null);
  h.check('rate limit order', 'an invalid API key is rejected with 401 before any limit applies');

  // 6. SDK는 Retry-After만큼 기다렸다가 다시 보내, 네 건 모두 정확히 한 번씩 만들어진다.
  const sdk = new Naru({ apiKey: keyC, baseUrl: api.url });
  const startedAt = Date.now();
  const texts = ['sdk-1', 'sdk-2', 'sdk-3', 'sdk-4'];

  for (const text of texts) {
    await sdk.messages.create({ text, targets: [{ channelId }] });
  }

  const sdkMessages = await h.prisma.message.count({ where: { body: { in: texts } } });

  assert.equal(sdkMessages, 4);
  assert.ok(Date.now() - startedAt >= 900, 'the SDK waited for Retry-After');
  h.check(
    'sdk rate limit',
    `4 sends took ${Date.now() - startedAt}ms, created 4 messages, no duplicates`,
  );

  // 7. SDK는 재시도 횟수를 다 쓰면 NaruError(429)를 던진다.
  const noRetry = new Naru({ apiKey: keyD, baseUrl: api.url, maxRetries: 0 });
  await noRetry.messages.create({ text: 'd1', targets: [{ channelId }] });
  await noRetry.messages.create({ text: 'd2', targets: [{ channelId }] });

  await assert.rejects(
    noRetry.messages.create({ text: 'd3', targets: [{ channelId }] }),
    (error) => error instanceof NaruError && error.status === 429 && error.code === 'RATE_LIMITED',
  );
  h.check('sdk rate limit error', 'maxRetries 0 -> NaruError 429 RATE_LIMITED');

  // 8. Valkey가 없어도 API는 뜨고, 한도 없이 요청을 받는다(fail-open).
  const degraded = await h.startApi({ ...LIMITS, VALKEY_URL: 'redis://localhost:6399/1' }, '3045');
  const viaDegraded = [];

  for (const index of [1, 2, 3, 4, 5]) {
    viaDegraded.push(
      await raw(keyB, '/v1/messages', {
        base: degraded.url,
        body: { text: `open-${index}`, targets: [{ channelId }] },
      }),
    );
  }

  assert.deepEqual(
    viaDegraded.map((response) => response.status),
    [202, 202, 202, 202, 202],
  );
  // 한도를 확인했다면 헤더가 붙는다. 없다는 것은 확인을 건너뛰고(fail-open) 통과시켰다는 뜻이다.
  assert.ok(viaDegraded.every((response) => response.headers.get('x-ratelimit-limit') === null));
  assert.equal(first.headers.get('x-ratelimit-limit'), '2', 'the healthy API does set the header');
  h.check(
    'rate limit fail-open',
    'Valkey unreachable: the API booted and accepted 5 requests at a limit of 1/s',
  );

  // 만든 메시지가 모두 끝나야 마지막의 "모든 Delivery 종료" 검사를 통과한다.
  await h.until(
    'rate-limit deliveries to settle',
    async () =>
      (await h.prisma.delivery.count({
        where: {
          message: { projectId: project.id },
          status: { notIn: ['SENT', 'FAILED', 'CANCELED'] },
        },
      })) === 0,
  );

  await h.stop(api.child);
  await h.stop(degraded.child);
  await h.stop(worker);
}
