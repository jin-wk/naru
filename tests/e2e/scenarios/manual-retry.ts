// 수동 재시도: 실패한 메시지를 다시 보낸다. 이전 시도 이력은 남는다.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Harness } from '../support/harness.ts';
import type { Messaging } from '../support/messaging.ts';

export async function manualRetryScenarios(h: Harness, m: Messaging) {
  const { call, request, check, until, prisma, sinkRequests } = h;
  const retry = (id: string) =>
    request(`/v1/messages/${id}/retry`, { token: m.apiKey, method: 'POST' });

  // 1. 5번 실패 -> FAILED -> 수동 재시도 -> 6번째 성공
  const flaky = await m.send('flaky/5');
  const failed = await m.settled(flaky.id);

  assert.equal(failed.status, 'FAILED');

  const history = failed.deliveries[0].attempts;

  assert.equal((await retry(flaky.id)).status, 202);

  const recovered = await until('retried message', async () => {
    const message = await m.read(flaky.id);

    return message.status === 'COMPLETED' && message;
  });

  assert.equal(recovered.deliveries[0].attempts.length, 6);
  assert.deepEqual(recovered.deliveries[0].attempts.slice(0, 5), history);
  assert.equal(recovered.deliveries[0].attempts[5].attemptNumber, 6);
  check('manual retry', 'COMPLETED on attempt 6, earlier attempts unchanged');

  assert.equal((await retry(flaky.id)).status, 409);
  check('retry completed message', '409');

  // 2. 계속 실패: 수동 재시도마다 5번의 기회를 새로 받고, 동시 요청은 한 번만 적용된다
  const failing = await m.send('500');
  await m.settled(failing.id);
  const both = await Promise.all([retry(failing.id), retry(failing.id)]);

  assert.deepEqual(both.map((r) => r.status).sort(), [202, 409]);
  await until('second failure', async () => {
    const message = await m.read(failing.id);

    return message.deliveries[0].attempts.length === 10 && message.status === 'FAILED';
  });
  await sleep(2000);
  assert.equal((await sinkRequests(failing.path)).length, 10);
  check('concurrent manual retry', 'one extra round: 5 -> 10 attempts');

  // 3. 부분 실패: 성공한 Delivery는 다시 보내지 않는다
  const good = await m.createChannel('ok');
  const bad = await m.createChannel('flaky/1');
  await prisma.channel.update({ where: { id: bad.channelId }, data: { maxAttempts: 1 } });
  const mixed = await call('/v1/messages', {
    token: m.apiKey,
    body: { text: 'mixed', targets: [{ channelId: good.channelId }, { channelId: bad.channelId }] },
  });

  assert.equal((await m.settled(mixed.id)).status, 'PARTIALLY_FAILED');
  assert.equal((await retry(mixed.id)).status, 202);
  await until('mixed message', async () => (await m.read(mixed.id)).status === 'COMPLETED');
  assert.equal((await sinkRequests(good.path)).length, 1);
  assert.equal((await sinkRequests(bad.path)).length, 2);
  check('partial retry', 'only the failed delivery was resent');
}
