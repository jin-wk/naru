// Provider 속도 제한: Discord 한도가 2/s면 Worker가 두 대여도 합쳐서 2/s를 지킨다.
import assert from 'node:assert/strict';
import type { Harness } from '../support/harness.ts';
import type { Messaging } from '../support/messaging.ts';

/** Worker 한 대가 이미 떠 있는 상태에서 한 대를 더 띄워 확인한다. */
export async function providerRateLimitScenario(h: Harness, m: Messaging) {
  const second = await h.startWorker({}, '3042');
  const channel = await m.createChannel('ok', 'DISCORD');
  const messages = await Promise.all(Array.from({ length: 8 }, () => m.sendTo(channel)));

  for (const message of messages) {
    assert.equal((await m.settled(message.id)).status, 'COMPLETED');
  }

  const sent = (await h.sinkRequests(channel.path)).map((entry) => Date.parse(entry.at)).sort();
  const span = sent.at(-1)! - sent[0];

  assert.equal(sent.length, 8);
  assert.ok(span >= 2900, `8 sends within ${span}ms`);
  h.check('rate limit', `8 sends took ${span}ms at 2/s with two workers`);

  await h.stop(second);
}
