// 멱등성: 같은 Idempotency-Key로 몇 번을 요청해도 메시지는 하나만 만들어진다.
import assert from 'node:assert/strict';
import type { Harness } from '../support/harness.ts';
import type { Messaging } from '../support/messaging.ts';

export async function idempotencyScenarios(h: Harness, m: Messaging) {
  const { call, request, check, until, prisma, sink } = h;
  const ok = await m.createChannel('ok');
  const body = { text: 'idem', metadata: { a: 1, b: 2 }, targets: [{ channelId: ok.channelId }] };
  const rows = () => prisma.message.count({ where: { body: 'idem' } });
  const postMessage = (payload: unknown, key?: string, token = m.apiKey) =>
    request('/v1/messages', {
      token,
      body: payload,
      headers: key ? { 'idempotency-key': key } : {},
    });
  const expire = (key: string) =>
    prisma.idempotencyKey.updateMany({ where: { key }, data: { expiresAt: new Date(0) } });

  // 1. 동시에 10번 보내도 메시지는 하나
  const responses = await Promise.all(Array.from({ length: 10 }, () => postMessage(body, 'k1')));
  const created = responses[0].body;

  assert.deepEqual(
    responses.map((r) => r.status),
    Array(10).fill(202),
  );
  assert.equal(new Set(responses.map((r) => r.body.id)).size, 1);
  assert.equal(await rows(), 1);
  assert.equal(await prisma.idempotencyKey.count({ where: { key: 'k1' } }), 1);

  const [delivery] = created.deliveries;

  assert.equal(await prisma.outboxEvent.count({ where: { aggregateId: delivery.id } }), 1);
  await m.settled(created.id);
  assert.equal((await h.sinkRequests(ok.path)).length, 1);
  check('idempotency concurrent', '10 requests -> 1 message, 1 send');

  // 2. 같은 키로 다시 요청하면 처음 응답을 그대로 돌려준다
  const reordered = await postMessage({ ...body, metadata: { b: 2, a: 1 } }, 'k1');

  assert.equal(reordered.status, 202);
  assert.equal(reordered.body.id, created.id);
  assert.equal(reordered.body.deliveries[0].status, 'PENDING');
  check('idempotency replay', 'stored first response, even with reordered keys');

  // 3. 같은 키에 다른 내용은 거절한다
  const changed = await postMessage({ ...body, text: 'other' }, 'k1');

  assert.equal(changed.status, 409);
  assert.equal(changed.body.error.code, 'IDEMPOTENCY_KEY_REUSED');
  check('idempotency reuse', '409 for a different body');

  // 4. 키가 없으면 매번 새로 만든다
  const first = await postMessage(body);
  const second = await postMessage(body);

  assert.notEqual(first.body.id, second.body.id);
  check('no key', 'two requests -> two messages');

  // 5. 만료된 키는 다시 쓸 수 있다
  await expire('k1');
  const afterExpiry = await postMessage(body, 'k1');

  assert.equal(afterExpiry.status, 202);
  assert.notEqual(afterExpiry.body.id, created.id);
  check('idempotency expiry', 'expired key creates a new message');

  // 6. 실패한 요청은 키를 소비하지 않는다
  const rejected = await postMessage({ ...body, targets: [{ channelId: 'missing' }] }, 'k2');

  assert.equal(rejected.status, 422);
  assert.equal((await postMessage(body, 'k2')).status, 202);
  check('idempotency after 422', 'key stays usable');

  assert.equal((await postMessage(body, 'x'.repeat(256))).status, 400);
  check('idempotency bad header', '400');

  // 7. 키는 프로젝트마다 따로다
  const other = await call('/v1/projects', { body: { name: 'other' } });
  const otherKey = (await call(`/v1/projects/${other.id}/api-keys`, { body: { name: 'o' } })).key;
  const otherChannel = await call('/v1/channels', {
    body: {
      projectId: other.id,
      type: 'SLACK',
      name: 'other',
      credentials: { webhookUrl: `${sink}/slack/ok/other` },
    },
  });
  const elsewhere = await postMessage(
    { ...body, targets: [{ channelId: otherChannel.id }] },
    'k1',
    otherKey,
  );

  assert.equal(elsewhere.status, 202);
  check('idempotency scope', 'the same key is independent per project');

  const foreign = await request(`/v1/messages/${first.body.id}/retry`, {
    token: otherKey,
    method: 'POST',
  });

  assert.equal(foreign.status, 404);
  check('retry other project', '404');

  // 8. 만료된 키는 Reconciler가 지운다
  await expire('k2');
  await until('expired keys to be purged', async () => {
    return (await prisma.idempotencyKey.count({ where: { key: 'k2' } })) === 0;
  });
  check('idempotency purge', 'Reconciler removed the expired key');

  await until('all messages to settle', async () => {
    const open = await prisma.message.count({
      where: { status: { in: ['PENDING', 'PROCESSING'] } },
    });

    return open === 0;
  });
}
