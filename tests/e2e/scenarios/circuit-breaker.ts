// Circuit Breaker: 연달아 실패한 채널은 잠시 발송을 멈추고, 시험 발송이 성공하면 다시 연다.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildDeliveryJobId } from '@naru/contracts';
import type { Harness } from '../support/harness.ts';
import type { Messaging } from '../support/messaging.ts';

const OPEN_MS = 4000;

/** 차단 시간을 길게 잡은 Worker를 띄워 확인하고, 그 Worker를 돌려준다. */
export async function circuitBreakerScenarios(h: Harness, m: Messaging) {
  const { check, until, prisma, slackQueue, sinkRequests } = h;
  const worker = await h.startWorker({
    CIRCUIT_FAILURE_THRESHOLD: '3',
    CIRCUIT_OPEN_MS: String(OPEN_MS),
    CIRCUIT_MAX_DEFER_MS: '8000',
  });
  const times = async (path: string) =>
    (await sinkRequests(path)).map((entry) => Date.parse(entry.at));

  // 1. 3번 실패 -> 차단. 차단 중에는 그 채널로 요청이 나가지 않고, 다른 채널은 정상 발송된다
  const broken = await m.createChannel('flaky/3');
  const first = await m.sendTo(broken);
  await until('three failures', async () => (await sinkRequests(broken.path)).length === 3);
  const second = await m.sendTo(broken);
  const healthy = await m.send('ok');

  assert.equal((await m.settled(healthy.id)).status, 'COMPLETED');

  const job = await until('the blocked job to be delayed', async () => {
    const found = await slackQueue.getJob(buildDeliveryJobId(second.deliveryId, 0, 0));

    return (await found?.getState()) === 'delayed' && found;
  });

  assert.ok(job.data.deferrals >= 1);
  await sleep(2000);
  assert.equal((await sinkRequests(broken.path)).length, 3);

  const blocked = await prisma.delivery.findUniqueOrThrow({
    where: { id: second.deliveryId },
    include: { attempts: true },
  });

  assert.deepEqual(
    [blocked.status, blocked.attemptCount, blocked.attempts.length],
    ['QUEUED', 0, 0],
  );
  assert.equal((await m.read(first.id)).deliveries[0].attempts.length, 3);
  assert.equal(await prisma.outboxEvent.count({ where: { aggregateId: second.deliveryId } }), 1);
  check('circuit open', 'no requests, no attempts used, not republished; other channel sent');

  // 2. 차단 시간이 지나면 시험 발송을 하고, 성공하면 밀린 것까지 보낸다
  assert.equal((await m.settled(first.id)).status, 'COMPLETED');
  assert.equal((await m.settled(second.id)).status, 'COMPLETED');

  const sent = await times(broken.path);
  const probeDelay = sent[3] - sent[2];

  assert.equal(sent.length, 5);
  assert.ok(probeDelay >= OPEN_MS - 100, `probed after ${probeDelay}ms`);
  assert.equal(
    (await m.read(first.id)).deliveries[0].attempts.length +
      (await m.read(second.id)).deliveries[0].attempts.length,
    5,
  );
  check('circuit half-open', `probe after ${probeDelay}ms, then both COMPLETED`);

  // 3. 시험 발송이 실패하면 다시 차단한다
  const dead = await m.send('500');
  const message = await m.settled(dead.id, 40_000);
  const attempts = await times(dead.path);

  assert.equal(message.status, 'FAILED');
  assert.equal(attempts.length, 5);

  const gaps = [attempts[3] - attempts[2], attempts[4] - attempts[3]];

  assert.ok(
    gaps.every((gap) => gap >= OPEN_MS - 100),
    `gaps ${gaps}`,
  );
  check('circuit reopen', `failed probes spaced ${gaps.join('ms, ')}ms; FAILED after 5 sends`);

  return worker;
}
