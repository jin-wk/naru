// 재시도와 장애 복구: Provider 실패, Worker 강제 종료, Valkey 유실 후에도 발송이 끝까지 가는지 확인한다.
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildDeliveryJobId, SEND_JOB_NAME } from '@naru/contracts';
import { USER } from '../support/env.ts';
import type { Harness } from '../support/harness.ts';
import { attemptSummary, type Messaging } from '../support/messaging.ts';

/** 마지막으로 띄운 Worker를 돌려준다. 이어지는 시나리오가 그대로 쓴다. */
export async function deliveryRecoveryScenarios(h: Harness, m: Messaging) {
  let worker = await h.startWorker();

  await retriesTemporaryFailure(h, m);
  await stopsRetrying(h, m);
  await waitsForRetryAfter(h, m);
  worker = await recoversFromWorkerKill(h, m, worker);
  worker = await recoversQueuedFromValkeyFlush(h, m, worker);
  worker = await recoversRetryWaitFromValkeyFlush(h, m, worker);
  await recoversFromLeftoverFailedJob(h, m);

  return worker;
}

/** 두 번 실패한 뒤 성공한다. 끝난 Delivery에 작업이 다시 와도 보내지 않는다. */
async function retriesTemporaryFailure(h: Harness, m: Messaging) {
  const sent = await m.send('flaky/2');
  const message = await m.settled(sent.id);
  const [delivery] = message.deliveries;

  assert.equal(message.status, 'COMPLETED');
  assert.deepEqual(
    delivery.attempts.map((a) => [a.attemptNumber, a.status]),
    [
      [1, 'FAILED_RETRYABLE'],
      [2, 'FAILED_RETRYABLE'],
      [3, 'SUCCEEDED'],
    ],
  );
  assert.equal((await h.sinkRequests(sent.path)).length, 3);
  h.check('flaky', `COMPLETED after ${attemptSummary(message)}`);

  const { organizationId } = await h.prisma.organizationMember.findFirstOrThrow({
    where: { clerkUserId: USER },
  });
  await h.slackQueue.add(
    SEND_JOB_NAME,
    { deliveryId: sent.deliveryId, organizationId },
    { jobId: `duplicate-${sent.deliveryId}` },
  );
  await sleep(1500);

  assert.equal((await h.sinkRequests(sent.path)).length, 3);
  assert.equal((await m.read(sent.id)).deliveries[0].attempts.length, 3);
  h.check('duplicate job', 'no extra send');
}

/** 계속 실패하면 maxAttempts(5)에서 멈추고, 영구 실패(400)는 재시도하지 않는다. */
async function stopsRetrying(h: Harness, m: Messaging) {
  const failing = await m.send('500');
  const rejected = await m.send('400');
  const message = await m.settled(failing.id);

  assert.equal(message.status, 'FAILED');
  assert.equal(message.deliveries[0].attempts.length, 5);
  await sleep(2000);
  assert.equal((await h.sinkRequests(failing.path)).length, 5);
  h.check('always 500', `FAILED after exactly 5 attempts`);

  assert.equal((await m.settled(rejected.id)).deliveries[0].attempts.length, 1);
  h.check('400', 'FAILED without retry');
}

/** 429는 Retry-After(2초)가 지나기 전에 재시도하지 않는다. */
async function waitsForRetryAfter(h: Harness, m: Messaging) {
  const limited = await m.send('429');
  const times = await h.until('a second 429 request', async () => {
    const requests = await h.sinkRequests(limited.path);

    return requests.length >= 2 && requests.map((entry) => Date.parse(entry.at));
  });
  const gap = times[1] - times[0];

  assert.ok(gap >= 2000, `retried after ${gap}ms`);
  h.check('429', `second attempt after ${gap}ms`);
  await m.settled(limited.id);
}

/** 발송 중에 Worker가 죽으면 Reconciler가 회수해 다시 보낸다. */
async function recoversFromWorkerKill(h: Harness, m: Messaging, worker: ChildProcess) {
  const hanging = await m.send('hang/1');
  await h.until(
    'the request to reach the sink',
    async () => (await h.sinkRequests(hanging.path))[0],
  );
  await h.stop(worker, 'SIGKILL');

  assert.equal((await m.read(hanging.id)).deliveries[0].status, 'SENDING');

  const restarted = await h.startWorker();
  const message = await m.settled(hanging.id);

  assert.equal(message.status, 'COMPLETED');
  assert.equal(attemptSummary(message), 'WORKER_LOST, SUCCEEDED');
  h.check('worker SIGKILL', `COMPLETED after ${attemptSummary(message)}`);

  return restarted;
}

/** 큐에서 밀려 있는 작업은 다시 등록하지 않지만, Valkey가 비워지면 다시 등록한다. */
async function recoversQueuedFromValkeyFlush(h: Harness, m: Messaging, worker: ChildProcess) {
  await h.slackQueue.pause();
  const queued = [await m.send('ok'), await m.send('ok'), await m.send('ok')];

  for (const item of queued) {
    await m.deliveryIs(item.id, 'QUEUED');
  }

  const ids = queued.map((item) => item.deliveryId);
  const events = () => h.prisma.outboxEvent.count({ where: { aggregateId: { in: ids } } });
  await sleep(5000);

  assert.equal(await events(), 3);
  h.check('backlog', 'waiting jobs were not republished');

  await h.stop(worker);
  await h.redis.flushdb();
  assert.equal(await h.slackQueue.getJob(buildDeliveryJobId(ids[0], 0, 0)), undefined);

  const restarted = await h.startWorker();

  for (const item of queued) {
    assert.equal((await m.settled(item.id)).status, 'COMPLETED');
    assert.equal((await h.sinkRequests(item.path)).length, 1);
  }

  h.check('valkey flush (QUEUED)', `3 deliveries COMPLETED, one send each`);

  return restarted;
}

/** 재시도를 기다리는 중에 Valkey가 비워져도, 예약이 DB에 있으므로 이어진다. */
async function recoversRetryWaitFromValkeyFlush(h: Harness, m: Messaging, worker: ChildProcess) {
  const waiting = await m.send('429');
  await m.deliveryIs(waiting.id, 'RETRY_WAIT');
  await h.stop(worker, 'SIGKILL');
  await h.redis.flushdb();

  const restarted = await h.startWorker();
  const message = await m.settled(waiting.id, 40_000);

  assert.equal(message.deliveries[0].attempts.length, 5);
  h.check('valkey flush (RETRY_WAIT)', `reached ${message.status} after 5 attempts`);

  return restarted;
}

/** 실패한 작업이 같은 jobId로 큐에 남아 있어도 지우고 다시 등록한다. */
async function recoversFromLeftoverFailedJob(h: Harness, m: Messaging) {
  await h.slackQueue.pause();
  const stuck = await m.send('ok');
  await m.deliveryIs(stuck.id, 'QUEUED');

  // 대기 중인 작업을 failed 목록으로 직접 옮겨 그 상황을 만든다.
  const jobId = buildDeliveryJobId(stuck.deliveryId, 0, 0);
  const prefix = `bull:${h.slackQueue.name}`;
  await h.redis.zadd(`${prefix}:failed`, Date.now(), jobId);
  await h.redis.lrem(`${prefix}:wait`, 0, jobId);
  await h.redis.lrem(`${prefix}:paused`, 0, jobId);

  assert.equal(await (await h.slackQueue.getJob(jobId))!.getState(), 'failed');
  await h.slackQueue.resume();

  assert.equal((await m.settled(stuck.id)).status, 'COMPLETED');
  h.check('failed job left behind', 'removed and republished');
}
