// 장애 주입 E2E: 재시도, Worker 강제 종료, Valkey 유실 후에도 모든 Delivery가 종단 상태에 도달하는지 확인한다.
// 개발 중인 데이터와 섞이지 않도록 전용 DB(*_e2e)와 Valkey DB 1을 쓰며, 시작할 때 둘 다 비운다.
//
// 준비:
//   docker compose exec -T postgres createdb -U naru naru_e2e
//   U=postgresql://naru:naru@localhost:5433/naru_e2e
//   DATABASE_URL=$U DIRECT_URL=$U pnpm --filter @naru/database exec prisma migrate deploy
// 실행(루트에서, 빌드 포함): pnpm e2e
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { createWriteStream, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  buildDeliveryJobId,
  DELIVERY_QUEUE_BY_CHANNEL,
  QUEUE_NAMES,
  SEND_JOB_NAME,
} from '@naru/contracts';
import { createPrismaClient } from '@naru/database';
import type { MessageDetail } from '@naru/sdk';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { analyticsScenarios } from './analytics.ts';
import { batchScenarios } from './batch.ts';
import { campaignScenarios } from './campaign.ts';
import { channelScenarios } from './channels.ts';
import { dashboardMessageScenarios } from './dashboard-messages.ts';
import type { Body, Env, RequestOptions, SinkRequest } from './harness.ts';
import { projectScenarios } from './projects.ts';
import { rateLimitScenarios } from './rate-limit.ts';
import { scheduledScenarios } from './scheduled.ts';
import { smtpScenarios } from './smtp.ts';
import { templateScenarios } from './templates.ts';
import { usageScenarios } from './usage.ts';
import { webhookScenarios } from './webhooks.ts';

const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://naru:naru@localhost:5433/naru_e2e';
const VALKEY_URL = process.env.E2E_VALKEY_URL ?? 'redis://localhost:6380/1';

// 이 스크립트는 DB와 Valkey를 비운다. 개발용을 가리키면 실행하지 않는다.
assert.match(new URL(DATABASE_URL).pathname, /_e2e$/, 'E2E_DATABASE_URL must end with _e2e');
assert.match(new URL(VALKEY_URL).pathname, /^\/[1-9]\d*$/, 'E2E_VALKEY_URL must use a non-zero db');

const SINK = 'http://localhost:4020';
const STRICT_API = 'http://localhost:3043';
const API = 'http://localhost:3040';
const USER = 'e2e-reliability';
const root = resolve(import.meta.dirname, '../..');
const logDir = mkdtempSync(join(tmpdir(), 'naru-e2e-'));
const children = new Set<ChildProcess>();

// 개발용 .env의 Provider 주소 재정의가 섞이지 않게 비운다(빈 값은 .env보다 우선하고 미설정으로 검증된다).
const sharedEnv = {
  ...process.env,
  DATABASE_URL,
  VALKEY_URL,
  RESEND_BASE_URL: '',
  SLACK_API_BASE_URL: '',
  DISCORD_API_BASE_URL: '',
  TELEGRAM_API_BASE_URL: '',
  // sink가 localhost의 http라서 허용한다. 차단 동작은 이 값을 끈 프로세스로 따로 확인한다.
  ALLOW_PRIVATE_WEBHOOK_ENDPOINTS: 'true',
  ALLOW_PRIVATE_SMTP_HOSTS: 'true',
  // 기존 시나리오는 한 조직에서 짧은 시간에 많이 보낸다. 한도는 rate-limit.ts에서 낮춘 API로 따로 확인한다.
  API_RATE_LIMIT_WRITE_PER_SEC: '10000',
  API_RATE_LIMIT_READ_PER_SEC: '10000',
  API_RATE_LIMIT_BATCH_PER_SEC: '10000',
  // 기존 시나리오가 월 상한에 걸리지 않게 크게 둔다. 상한은 usage.ts에서 조직별로 낮춰 확인한다.
  MONTHLY_DELIVERY_LIMIT: '100000000',
  API_RATE_LIMIT_BURST_SECONDS: '10',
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
  OUTBOX_STALE_PROCESSING_MS: '2000',
  CAMPAIGN_POLL_INTERVAL_MS: '300',
  CAMPAIGN_GRACE_MS: '600000',
  WEBHOOK_TIMEOUT_MS: '2000',
  WEBHOOK_MAX_ATTEMPTS: '3',
  WEBHOOK_RETRY_BASE_MS: '300',
  WEBHOOK_RETRY_MAX_MS: '600',
  CIRCUIT_FAILURE_THRESHOLD: '5',
  CIRCUIT_OPEN_MS: '1000',
  CIRCUIT_MAX_DEFER_MS: '2000',
  RATE_LIMIT_SLACK_PER_SEC: '100',
  RATE_LIMIT_TELEGRAM_PER_SEC: '100',
  // 대량 발송 시나리오는 Telegram 채널을 sink로 보낸다(경로: /telegram/bot<토큰>/sendMessage).
  TELEGRAM_API_BASE_URL: `${SINK}/telegram`,
  RATE_LIMIT_DISCORD_PER_SEC: '2',
};

function start(name: string, cwd: string, script: string, env: Env) {
  const child = spawn(process.execPath, [script], { cwd: resolve(root, cwd), env });
  const log = createWriteStream(join(logDir, `${name}.log`), { flags: 'a' });

  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  children.add(child);
  child.once('exit', () => children.delete(child));

  return child;
}

async function stop(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  const exited = new Promise((done) => child.once('exit', done));
  child.kill(signal);
  await exited;
}

async function until<T>(label: string, probe: () => Promise<T>, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const value = await probe().catch(() => null);

    if (value) {
      return value as Exclude<T, false | 0 | '' | null | undefined>;
    }

    await sleep(100);
  }

  throw new Error(`Timed out waiting for ${label} (logs: ${logDir})`);
}

const up = (url: string) => until(url, async () => (await fetch(url)).ok);

async function startWorker(overrides: Env = {}, port = '3041') {
  const env = { ...workerEnv, ...overrides, WORKER_HEALTH_PORT: port };
  const worker = start('worker', 'apps/worker', 'dist/main.js', env);
  await up(`http://localhost:${port}`);

  return worker;
}

/** 환경 변수를 바꾼 API를 하나 더 띄운다. */
async function startApi(overrides: Env, port: string) {
  const child = start(`api-${port}`, 'tests', 'e2e/api-server.ts', {
    ...sharedEnv,
    ...overrides,
    PORT: port,
  });
  const url = `http://localhost:${port}`;
  await up(`${url}/health`);

  return { child, url };
}

/** 내부 주소 허용을 끈 API를 하나 더 띄운다. */
async function startStrictApi() {
  const child = start('api-strict', 'tests', 'e2e/api-server.ts', {
    ...sharedEnv,
    PORT: '3043',
    ALLOW_PRIVATE_WEBHOOK_ENDPOINTS: 'false',
  });
  await up(`${STRICT_API}/health`);

  return { child, url: STRICT_API };
}

async function request(
  path: string,
  { token, body, headers = {}, method, base = API }: RequestOptions = {},
): Promise<{ status: number; body: Body }> {
  const response = await fetch(base + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : { 'x-test-user': USER }),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();

  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function call(path: string, options?: RequestOptions): Promise<Body> {
  const { status, body } = await request(path, options);

  assert.ok(status < 300, `${path} -> ${status} ${JSON.stringify(body)}`);

  return body;
}

const sinkRequests = async (path: string) => {
  const response = await fetch(`${SINK}/requests`);

  return ((await response.json()) as SinkRequest[]).filter((entry) => entry.path === path);
};

const prisma = createPrismaClient(DATABASE_URL);
const redis = new Redis(VALKEY_URL, { maxRetriesPerRequest: null });
const slackQueue = new Queue(DELIVERY_QUEUE_BY_CHANNEL.SLACK, { connection: redis });
const webhookQueue = new Queue(QUEUE_NAMES.webhook, { connection: redis });

let project: { id: string };
let apiKey: string;
let sequence = 0;

/** sink 경로로 향하는 웹훅 채널을 만든다. */
async function createChannel(mode: string, type = 'SLACK') {
  sequence += 1;
  const path = `/${type.toLowerCase()}/${mode}/${sequence}`;
  const channel = await call('/v1/channels', {
    body: {
      projectId: project.id,
      type,
      name: `channel-${sequence}`,
      credentials: { webhookUrl: SINK + path },
    },
  });

  return { path, channelId: channel.id };
}

async function sendTo({ path, channelId }: { path: string; channelId: string }, text = path) {
  const message = await call('/v1/messages', {
    token: apiKey,
    body: { text, targets: [{ channelId }] },
  });

  return { path, id: message.id, deliveryId: message.deliveries[0].id };
}

const send = async (mode: string) => sendTo(await createChannel(mode), mode);

const read = (id: string): Promise<MessageDetail> => call(`/v1/messages/${id}`, { token: apiKey });

const settled = (id: string, timeoutMs?: number) =>
  until(
    `message ${id} to settle`,
    async () => {
      const message = await read(id);

      return ['COMPLETED', 'FAILED', 'PARTIALLY_FAILED'].includes(message.status) && message;
    },
    timeoutMs,
  );

const deliveryIs = (id: string, status: string) =>
  until(`delivery of ${id} to be ${status}`, async () => {
    const message = await read(id);

    return message.deliveries[0].status === status && message;
  });

const summary = (message: MessageDetail) =>
  message.deliveries[0].attempts.map((attempt) => attempt.errorCode ?? attempt.status).join(', ');

function check(name: string, detail: string) {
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
    assert.equal(await (await slackQueue.getJob(jobId))!.getState(), 'failed');
    await slackQueue.resume();

    assert.equal((await settled(stuck.id)).status, 'COMPLETED');
    check('failed job left behind', 'removed and republished');
  }

  await idempotencyScenarios();
  await manualRetryScenarios();

  await stop(worker);
  worker = await circuitScenarios();
  await rateLimitScenario();
  await stop(worker);
  await webhookScenarios({
    sink: SINK,
    prisma,
    redis,
    webhookQueue,
    call,
    request,
    until,
    check,
    stop,
    startWorker,
    startStrictApi,
    sinkRequests,
  });
  await smtpScenarios({ call, request, until, check, stop, startWorker, startApi });
  await dashboardMessageScenarios({
    sink: SINK,
    prisma,
    call,
    request,
    until,
    check,
    stop,
    startWorker,
    sinkRequests,
  });
  await templateScenarios({
    sink: SINK,
    call,
    request,
    until,
    check,
    stop,
    startWorker,
    sinkRequests,
  });
  await analyticsScenarios({
    sink: SINK,
    prisma,
    call,
    request,
    until,
    check,
    stop,
    startWorker,
  });
  await scheduledScenarios({
    sink: SINK,
    prisma,
    redis,
    slackQueue,
    call,
    request,
    until,
    check,
    stop,
    startWorker,
    sinkRequests,
  });
  await batchScenarios({
    sink: SINK,
    prisma,
    call,
    request,
    until,
    check,
    stop,
    startWorker,
    sinkRequests,
  });
  await campaignScenarios({
    sink: SINK,
    prisma,
    call,
    request,
    until,
    check,
    stop,
    startWorker,
    sinkRequests,
  });
  await usageScenarios({
    sink: SINK,
    prisma,
    call,
    request,
    until,
    check,
    stop,
    startWorker,
  });
  await rateLimitScenarios({
    sink: SINK,
    prisma,
    call,
    until,
    check,
    stop,
    startWorker,
    startApi,
  });
  await channelScenarios({
    sink: SINK,
    slackQueue,
    call,
    request,
    until,
    check,
    stop,
    startWorker,
    sinkRequests,
  });

  await projectScenarios({
    sink: SINK,
    prisma,
    slackQueue,
    call,
    request,
    until,
    check,
    startWorker,
    sinkRequests,
  });

  const unfinished = await prisma.delivery.count({
    where: { status: { notIn: ['SENT', 'FAILED', 'CANCELED'] } },
  });
  assert.equal(unfinished, 0);
  check('all deliveries', 'terminal');

  const openWebhooks = await prisma.webhookEvent.count({
    where: { status: { notIn: ['DELIVERED', 'FAILED'] } },
  });
  assert.equal(openWebhooks, 0);
  check('all webhook events', 'terminal');
}

const postMessage = (body: unknown, key?: string, token = apiKey) =>
  request('/v1/messages', { token, body, headers: key ? { 'idempotency-key': key } : {} });

async function idempotencyScenarios() {
  const ok = await createChannel('ok');
  const body = { text: 'idem', metadata: { a: 1, b: 2 }, targets: [{ channelId: ok.channelId }] };
  const rows = () => prisma.message.count({ where: { body: 'idem' } });

  // 동시에 10번 보내도 메시지는 하나
  const responses = await Promise.all(Array.from({ length: 10 }, () => postMessage(body, 'k1')));
  assert.deepEqual(
    responses.map((r) => r.status),
    Array(10).fill(202),
  );
  assert.equal(new Set(responses.map((r) => r.body.id)).size, 1);
  assert.equal(await rows(), 1);
  assert.equal(await prisma.idempotencyKey.count({ where: { key: 'k1' } }), 1);
  const [delivery] = responses[0].body.deliveries;
  assert.equal(await prisma.outboxEvent.count({ where: { aggregateId: delivery.id } }), 1);
  await settled(responses[0].body.id);
  assert.equal((await sinkRequests(ok.path)).length, 1);
  check('idempotency concurrent', '10 requests -> 1 message, 1 send');

  const reordered = await postMessage({ ...body, metadata: { b: 2, a: 1 } }, 'k1');
  assert.equal(reordered.status, 202);
  assert.equal(reordered.body.id, responses[0].body.id);
  assert.equal(reordered.body.deliveries[0].status, 'PENDING');
  check('idempotency replay', 'stored first response, even with reordered keys');

  const changed = await postMessage({ ...body, text: 'other' }, 'k1');
  assert.equal(changed.status, 409);
  assert.equal(changed.body.error.code, 'IDEMPOTENCY_KEY_REUSED');
  check('idempotency reuse', '409 for a different body');

  const first = await postMessage(body);
  const second = await postMessage(body);
  assert.notEqual(first.body.id, second.body.id);
  check('no key', 'two requests -> two messages');

  await prisma.idempotencyKey.updateMany({
    where: { key: 'k1' },
    data: { expiresAt: new Date(0) },
  });
  const afterExpiry = await postMessage(body, 'k1');
  assert.equal(afterExpiry.status, 202);
  assert.notEqual(afterExpiry.body.id, responses[0].body.id);
  check('idempotency expiry', 'expired key creates a new message');

  // 실패한 요청은 키를 소비하지 않는다
  const rejected = await postMessage({ ...body, targets: [{ channelId: 'missing' }] }, 'k2');
  assert.equal(rejected.status, 422);
  assert.equal((await postMessage(body, 'k2')).status, 202);
  check('idempotency after 422', 'key stays usable');

  assert.equal((await postMessage(body, 'x'.repeat(256))).status, 400);
  check('idempotency bad header', '400');

  const other = await call('/v1/projects', { body: { name: 'other' } });
  const otherKey = (await call(`/v1/projects/${other.id}/api-keys`, { body: { name: 'o' } })).key;
  const otherChannel = await call('/v1/channels', {
    body: {
      projectId: other.id,
      type: 'SLACK',
      name: 'other',
      credentials: { webhookUrl: `${SINK}/slack/ok/other` },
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

  await prisma.idempotencyKey.updateMany({
    where: { key: 'k2' },
    data: { expiresAt: new Date(0) },
  });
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

const retry = (id: string) =>
  request(`/v1/messages/${id}/retry`, { token: apiKey, method: 'POST' });

async function manualRetryScenarios() {
  // 5번 실패 -> FAILED -> 수동 재시도 -> 6번째 성공
  const flaky = await send('flaky/5');
  const failed = await settled(flaky.id);
  assert.equal(failed.status, 'FAILED');
  const history = failed.deliveries[0].attempts;
  assert.equal((await retry(flaky.id)).status, 202);
  const recovered = await until('retried message', async () => {
    const message = await read(flaky.id);

    return message.status === 'COMPLETED' && message;
  });
  assert.equal(recovered.deliveries[0].attempts.length, 6);
  assert.deepEqual(recovered.deliveries[0].attempts.slice(0, 5), history);
  assert.equal(recovered.deliveries[0].attempts[5].attemptNumber, 6);
  check('manual retry', 'COMPLETED on attempt 6, earlier attempts unchanged');

  assert.equal((await retry(flaky.id)).status, 409);
  check('retry completed message', '409');

  // 계속 실패: 수동 재시도마다 예산 5회를 새로 받고, 동시 요청은 한 번만 적용된다
  const failing = await send('500');
  await settled(failing.id);
  const both = await Promise.all([retry(failing.id), retry(failing.id)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [202, 409]);
  await until('second failure', async () => {
    const message = await read(failing.id);

    return message.deliveries[0].attempts.length === 10 && message.status === 'FAILED';
  });
  await sleep(2000);
  assert.equal((await sinkRequests(failing.path)).length, 10);
  check('concurrent manual retry', 'one extra round: 5 -> 10 attempts');

  // 부분 실패: 성공한 Delivery는 다시 보내지 않는다
  const good = await createChannel('ok');
  const bad = await createChannel('flaky/1');
  await prisma.channel.update({ where: { id: bad.channelId }, data: { maxAttempts: 1 } });
  const mixed = await call('/v1/messages', {
    token: apiKey,
    body: { text: 'mixed', targets: [{ channelId: good.channelId }, { channelId: bad.channelId }] },
  });
  assert.equal((await settled(mixed.id)).status, 'PARTIALLY_FAILED');
  assert.equal((await retry(mixed.id)).status, 202);
  await until('mixed message', async () => (await read(mixed.id)).status === 'COMPLETED');
  assert.equal((await sinkRequests(good.path)).length, 1);
  assert.equal((await sinkRequests(bad.path)).length, 2);
  check('partial retry', 'only the failed delivery was resent');
}

/** 차단 시간을 길게 잡은 Worker로 바꿔, 열린 동안의 동작을 관찰한다. */
async function circuitScenarios() {
  const openMs = 4000;
  const worker = await startWorker({
    CIRCUIT_FAILURE_THRESHOLD: '3',
    CIRCUIT_OPEN_MS: String(openMs),
    CIRCUIT_MAX_DEFER_MS: '8000',
  });
  const times = async (path: string) =>
    (await sinkRequests(path)).map((entry) => Date.parse(entry.at));

  // 3번 실패 -> 차단 -> 차단 중에는 같은 채널로 요청이 나가지 않고, 다른 채널은 정상 발송된다
  const broken = await createChannel('flaky/3');
  const first = await sendTo(broken);
  await until('three failures', async () => (await sinkRequests(broken.path)).length === 3);
  const second = await sendTo(broken);
  const healthy = await send('ok');
  assert.equal((await settled(healthy.id)).status, 'COMPLETED');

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
  assert.equal((await read(first.id)).deliveries[0].attempts.length, 3);
  assert.equal(await prisma.outboxEvent.count({ where: { aggregateId: second.deliveryId } }), 1);
  check('circuit open', 'no requests, no attempts used, not republished; other channel sent');

  assert.equal((await settled(first.id)).status, 'COMPLETED');
  assert.equal((await settled(second.id)).status, 'COMPLETED');
  const sent = await times(broken.path);
  assert.equal(sent.length, 5);
  assert.ok(sent[3] - sent[2] >= openMs - 100, `probed after ${sent[3] - sent[2]}ms`);
  assert.equal(
    (await read(first.id)).deliveries[0].attempts.length +
      (await read(second.id)).deliveries[0].attempts.length,
    5,
  );
  check('circuit half-open', `probe after ${sent[3] - sent[2]}ms, then both COMPLETED`);

  // 시험 발송이 실패하면 다시 차단한다
  const dead = await send('500');
  const message = await settled(dead.id, 40_000);
  const attempts = await times(dead.path);
  assert.equal(message.status, 'FAILED');
  assert.equal(attempts.length, 5);
  const gaps = [attempts[3] - attempts[2], attempts[4] - attempts[3]];
  assert.ok(
    gaps.every((gap) => gap >= openMs - 100),
    `gaps ${gaps}`,
  );
  check('circuit reopen', `failed probes spaced ${gaps.join('ms, ')}ms; FAILED after 5 sends`);

  return worker;
}

/** Discord 큐 한도 2/s. Worker 두 대여도 합산해서 지켜야 한다. */
async function rateLimitScenario() {
  const second = await startWorker({}, '3042');
  const channel = await createChannel('ok', 'DISCORD');
  const messages = await Promise.all(Array.from({ length: 8 }, () => sendTo(channel)));

  for (const message of messages) {
    assert.equal((await settled(message.id)).status, 'COMPLETED');
  }

  const sent = (await sinkRequests(channel.path)).map((entry) => Date.parse(entry.at)).sort();
  const span = sent.at(-1)! - sent[0];
  assert.equal(sent.length, 8);
  assert.ok(span >= 2900, `8 sends within ${span}ms`);
  check('rate limit', `8 sends took ${span}ms at 2/s with two workers`);

  await stop(second);
}

async function organizationId() {
  const member = await prisma.organizationMember.findFirstOrThrow({ where: { clerkUserId: USER } });

  return member.organizationId;
}

try {
  await prisma.$executeRawUnsafe('TRUNCATE organization, outbox_event CASCADE');
  await redis.flushdb();

  start('sink', 'tests', 'e2e/sink.ts', { ...sharedEnv, PORT: '4020' });
  start('api', 'tests', 'e2e/api-server.ts', {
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
  await webhookQueue.close();
  redis.disconnect();
  await prisma.$disconnect();
}
