// 장애 주입 E2E: 재시도, Worker 강제 종료, Valkey 유실 후에도 모든 Delivery가 종단 상태에 도달하는지 확인한다.
// 개발 중인 데이터와 섞이지 않도록 전용 DB(*_e2e)와 Valkey DB 1을 쓰며, 시작할 때 둘 다 비운다.
//
// 준비:
//   docker compose exec -T postgres createdb -U notifyhub notifyhub_e2e
//   U=postgresql://notifyhub:notifyhub@localhost:5433/notifyhub_e2e
//   DATABASE_URL=$U DIRECT_URL=$U pnpm --filter @notifyhub/database exec prisma migrate deploy
// 실행: pnpm build && pnpm --filter @notifyhub/worker e2e
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createWriteStream, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildDeliveryJobId, DELIVERY_QUEUE_BY_CHANNEL, SEND_JOB_NAME } from '@notifyhub/contracts';
import { createPrismaClient } from '@notifyhub/database';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://notifyhub:notifyhub@localhost:5433/notifyhub_e2e';
const VALKEY_URL = process.env.E2E_VALKEY_URL ?? 'redis://localhost:6379/1';

// 이 스크립트는 DB와 Valkey를 비운다. 개발용을 가리키면 실행하지 않는다.
assert.match(new URL(DATABASE_URL).pathname, /_e2e$/, 'E2E_DATABASE_URL must end with _e2e');
assert.match(new URL(VALKEY_URL).pathname, /^\/[1-9]\d*$/, 'E2E_VALKEY_URL must use a non-zero db');

const SINK = 'http://localhost:4020';
const API = 'http://localhost:3040';
const WORKER = 'http://localhost:3041';
const USER = 'e2e-reliability';
const root = resolve(import.meta.dirname, '../../..');
const logDir = mkdtempSync(join(tmpdir(), 'notifyhub-e2e-'));
const children = new Set();

// 개발용 .env의 Provider 주소 재정의가 섞이지 않게 비운다(빈 값은 .env보다 우선하고 미설정으로 검증된다).
const sharedEnv = {
  ...process.env,
  DATABASE_URL,
  VALKEY_URL,
  RESEND_BASE_URL: '',
  SLACK_API_BASE_URL: '',
  DISCORD_API_BASE_URL: '',
  TELEGRAM_API_BASE_URL: '',
};
const workerEnv = {
  ...sharedEnv,
  WORKER_HEALTH_PORT: '3041',
  SEND_TIMEOUT_MS: '2000',
  RETRY_BASE_MS: '300',
  RETRY_MAX_MS: '1500',
  RECONCILE_INTERVAL_MS: '500',
  SENDING_STALE_MS: '4000',
  QUEUED_STALE_MS: '3000',
};

function start(name, cwd, script, env) {
  const child = spawn(process.execPath, [script], { cwd: resolve(root, cwd), env });
  const log = createWriteStream(join(logDir, `${name}.log`), { flags: 'a' });

  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  children.add(child);
  child.once('exit', () => children.delete(child));

  return child;
}

async function stop(child, signal = 'SIGTERM') {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  const exited = new Promise((done) => child.once('exit', done));
  child.kill(signal);
  await exited;
}

async function until(label, probe, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const value = await probe().catch(() => null);

    if (value) {
      return value;
    }

    await sleep(100);
  }

  throw new Error(`Timed out waiting for ${label} (logs: ${logDir})`);
}

const up = (url) => until(url, async () => (await fetch(url)).ok);

async function startWorker() {
  const worker = start('worker', 'apps/worker', 'dist/main.js', workerEnv);
  await up(WORKER);

  return worker;
}

async function call(path, { token, body, headers = {} } = {}) {
  const response = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : { 'x-test-user': USER }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
  const json = await response.json();

  assert.ok(response.ok, `${path} -> ${response.status} ${JSON.stringify(json)}`);

  return json;
}

const sinkRequests = async (path) =>
  (await (await fetch(`${SINK}/requests`)).json()).filter((entry) => entry.path === path);

const prisma = createPrismaClient(DATABASE_URL);
const redis = new Redis(VALKEY_URL, { maxRetriesPerRequest: null });
const slackQueue = new Queue(DELIVERY_QUEUE_BY_CHANNEL.SLACK, { connection: redis });

let project;
let apiKey;
let sequence = 0;

/** sink 경로로 향하는 Slack 채널을 만들고 메시지를 하나 보낸다. */
async function send(mode) {
  sequence += 1;
  const path = `/slack/${mode}/${sequence}`;
  const channel = await call('/v1/channels', {
    body: {
      projectId: project.id,
      type: 'SLACK',
      name: `channel-${sequence}`,
      credentials: { webhookUrl: SINK + path },
    },
  });
  const message = await call('/v1/messages', {
    token: apiKey,
    body: { text: mode, targets: [{ channelId: channel.id }] },
  });

  return { path, id: message.id, deliveryId: message.deliveries[0].id };
}

const read = (id) => call(`/v1/messages/${id}`, { token: apiKey });

const settled = (id, timeoutMs) =>
  until(
    `message ${id} to settle`,
    async () => {
      const message = await read(id);

      return ['COMPLETED', 'FAILED', 'PARTIALLY_FAILED'].includes(message.status) && message;
    },
    timeoutMs,
  );

const deliveryIs = (id, status) =>
  until(`delivery of ${id} to be ${status}`, async () => {
    const message = await read(id);

    return message.deliveries[0].status === status && message;
  });

const summary = (message) =>
  message.deliveries[0].attempts.map((attempt) => attempt.errorCode ?? attempt.status).join(', ');

function check(name, detail) {
  console.log(`PASS ${name}: ${detail}`);
}

async function scenarios() {
  let worker = await startWorker();

  // 1. 일시 장애: 두 번 실패 후 성공
  {
    const sent = await send('flaky/2');
    const message = await settled(sent.id);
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
    assert.equal((await sinkRequests(sent.path)).length, 3);
    check('flaky', `COMPLETED after ${summary(message)}`);

    // 2. 이미 끝난 Delivery에 작업이 다시 와도 발송하지 않는다
    await slackQueue.add(
      SEND_JOB_NAME,
      { deliveryId: sent.deliveryId, organizationId: await organizationId() },
      { jobId: `duplicate-${sent.deliveryId}` },
    );
    await sleep(1500);
    assert.equal((await sinkRequests(sent.path)).length, 3);
    assert.equal((await read(sent.id)).deliveries[0].attempts.length, 3);
    check('duplicate job', 'no extra send');
  }

  // 3. 계속 실패하면 maxAttempts(5)에서 멈춘다. 4. 영구 실패는 재시도하지 않는다
  {
    const failing = await send('500');
    const rejected = await send('400');
    const message = await settled(failing.id);

    assert.equal(message.status, 'FAILED');
    assert.equal(message.deliveries[0].attempts.length, 5);
    await sleep(2000);
    assert.equal((await sinkRequests(failing.path)).length, 5);
    check('always 500', `FAILED after exactly 5 attempts`);

    assert.equal((await settled(rejected.id)).deliveries[0].attempts.length, 1);
    check('400', 'FAILED without retry');
  }

  // 5. 429는 Retry-After(2초) 이전에 재시도하지 않는다
  {
    const limited = await send('429');
    const times = await until('a second 429 request', async () => {
      const requests = await sinkRequests(limited.path);

      return requests.length >= 2 && requests.map((entry) => Date.parse(entry.at));
    });
    const gap = times[1] - times[0];

    assert.ok(gap >= 2000, `retried after ${gap}ms`);
    check('429', `second attempt after ${gap}ms`);
    await settled(limited.id);
  }

  // 6. 발송 중 Worker 강제 종료 -> Reconciler가 회수해 재시도한다
  {
    const hanging = await send('hang/1');
    await until('the request to reach the sink', async () => (await sinkRequests(hanging.path))[0]);
    await stop(worker, 'SIGKILL');
    assert.equal((await read(hanging.id)).deliveries[0].status, 'SENDING');

    worker = await startWorker();
    const message = await settled(hanging.id);

    assert.equal(message.status, 'COMPLETED');
    assert.equal(summary(message), 'WORKER_LOST, SUCCEEDED');
    check('worker SIGKILL', `COMPLETED after ${summary(message)}`);
  }

  // 7. 밀려 있는(살아 있는) 작업은 다시 등록하지 않는다. 8. Valkey가 비워지면 다시 등록한다
  {
    await slackQueue.pause();
    const queued = [await send('ok'), await send('ok'), await send('ok')];

    for (const item of queued) {
      await deliveryIs(item.id, 'QUEUED');
    }

    const ids = queued.map((item) => item.deliveryId);
    const events = () => prisma.outboxEvent.count({ where: { aggregateId: { in: ids } } });
    await sleep(5000);
    assert.equal(await events(), 3);
    check('backlog', 'waiting jobs were not republished');

    await stop(worker);
    await redis.flushdb();
    assert.equal(await slackQueue.getJob(buildDeliveryJobId(ids[0], 0, 0)), undefined);
    worker = await startWorker();

    for (const item of queued) {
      assert.equal((await settled(item.id)).status, 'COMPLETED');
      assert.equal((await sinkRequests(item.path)).length, 1);
    }

    check('valkey flush (QUEUED)', `3 deliveries COMPLETED, one send each`);
  }

  // 9. 재시도 대기 중 Valkey 유실: 예약이 DB에 있으므로 그대로 이어진다
  {
    const waiting = await send('429');
    await deliveryIs(waiting.id, 'RETRY_WAIT');
    await stop(worker, 'SIGKILL');
    await redis.flushdb();
    worker = await startWorker();
    const message = await settled(waiting.id, 40_000);

    assert.equal(message.deliveries[0].attempts.length, 5);
    check('valkey flush (RETRY_WAIT)', `reached ${message.status} after 5 attempts`);
  }

  // 10. 끝난 작업이 같은 jobId로 남아 있어도 복구된다
  {
    await slackQueue.pause();
    const stuck = await send('ok');
    await deliveryIs(stuck.id, 'QUEUED');
    const jobId = buildDeliveryJobId(stuck.deliveryId, 0, 0);
    await redis.zadd(`bull:${slackQueue.name}:failed`, Date.now(), jobId);
    await redis.lrem(`bull:${slackQueue.name}:wait`, 0, jobId);
    await redis.lrem(`bull:${slackQueue.name}:paused`, 0, jobId);
    assert.equal(await (await slackQueue.getJob(jobId)).getState(), 'failed');
    await slackQueue.resume();

    assert.equal((await settled(stuck.id)).status, 'COMPLETED');
    check('failed job left behind', 'removed and republished');
  }

  const unfinished = await prisma.delivery.count({
    where: { status: { notIn: ['SENT', 'FAILED'] } },
  });
  assert.equal(unfinished, 0);
  check('all deliveries', 'terminal');

  await stop(worker);
}

async function organizationId() {
  const member = await prisma.organizationMember.findFirstOrThrow({ where: { clerkUserId: USER } });

  return member.organizationId;
}

try {
  await prisma.$executeRawUnsafe('TRUNCATE organization, outbox_event CASCADE');
  await redis.flushdb();

  start('sink', 'apps/api', 'e2e/sink.mjs', { ...sharedEnv, PORT: '4020' });
  start('api', 'apps/api', 'e2e/server.mjs', {
    ...sharedEnv,
    PORT: '3040',
    ALLOW_CUSTOM_WEBHOOK_HOSTS: 'true',
  });
  await up(`${SINK}/requests`);
  await up(`${API}/health`);

  project = await call('/v1/projects', { body: { name: 'reliability' } });
  apiKey = (await call(`/v1/projects/${project.id}/api-keys`, { body: { name: 'e2e' } })).key;

  await scenarios();
  console.log(`\nAll scenarios passed (logs: ${logDir})`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await Promise.all([...children].map((child) => stop(child, 'SIGKILL')));
  await slackQueue.close();
  redis.disconnect();
  await prisma.$disconnect();
}
