// 시나리오가 공유하는 실행 환경: 프로세스 실행, API 호출, DB·큐 접근, 결과 출력.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { createWriteStream, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DELIVERY_QUEUE_BY_CHANNEL, QUEUE_NAMES } from '@naru/contracts';
import { createPrismaClient } from '@naru/database';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import {
  API,
  DATABASE_URL,
  SINK,
  STRICT_API,
  sharedEnv,
  USER,
  VALKEY_URL,
  workerEnv,
} from './env.ts';
import type { Body, Env, RequestOptions, SinkRequest } from './types.ts';

const ROOT = resolve(import.meta.dirname, '../../..');

export type Harness = ReturnType<typeof createHarness>;

export function createHarness() {
  // E2E는 DB와 Valkey를 비운다. 개발용을 가리키면 실행하지 않는다.
  assert.match(new URL(DATABASE_URL).pathname, /_e2e$/, 'E2E_DATABASE_URL must end with _e2e');
  assert.match(
    new URL(VALKEY_URL).pathname,
    /^\/[1-9]\d*$/,
    'E2E_VALKEY_URL must use a non-zero db',
  );

  const logDir = mkdtempSync(join(tmpdir(), 'naru-e2e-'));
  const children = new Set<ChildProcess>();
  const prisma = createPrismaClient(DATABASE_URL);
  const redis = new Redis(VALKEY_URL, { maxRetriesPerRequest: null });
  const slackQueue = new Queue(DELIVERY_QUEUE_BY_CHANNEL.SLACK, { connection: redis });
  const webhookQueue = new Queue(QUEUE_NAMES.webhook, { connection: redis });

  // ── 프로세스 ──

  function start(name: string, cwd: string, script: string, env: Env) {
    const child = spawn(process.execPath, [script], { cwd: resolve(ROOT, cwd), env });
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

  async function startWorker(overrides: Env = {}, port = '3041') {
    const env = { ...workerEnv, ...overrides, WORKER_HEALTH_PORT: port };
    const worker = start('worker', 'apps/worker', 'dist/main.js', env);
    await up(`http://localhost:${port}`);

    return worker;
  }

  function startApiServer(name: string, env: Env) {
    return start(name, 'tests', 'e2e/support/api-server.ts', { ...sharedEnv, ...env });
  }

  /** 환경 변수를 바꾼 API를 하나 더 띄운다. */
  async function startApi(overrides: Env, port: string) {
    const child = startApiServer(`api-${port}`, { ...overrides, PORT: port });
    const url = `http://localhost:${port}`;
    await up(`${url}/health`);

    return { child, url };
  }

  /** 내부 주소 허용을 끈 API를 하나 더 띄운다. */
  async function startStrictApi() {
    const child = startApiServer('api-strict', {
      PORT: '3043',
      ALLOW_PRIVATE_WEBHOOK_ENDPOINTS: 'false',
    });
    await up(`${STRICT_API}/health`);

    return { child, url: STRICT_API };
  }

  // ── 기다리기 ──

  /** probe가 참인 값을 돌려줄 때까지 기다린다. */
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

  function up(url: string) {
    return until(url, async () => (await fetch(url)).ok);
  }

  // ── API 호출 ──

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

  /** 성공해야 하는 요청. 본문만 돌려준다. */
  async function call(path: string, options?: RequestOptions): Promise<Body> {
    const { status, body } = await request(path, options);

    assert.ok(status < 300, `${path} -> ${status} ${JSON.stringify(body)}`);

    return body;
  }

  /** sink가 이 경로로 받은 요청들 */
  async function sinkRequests(path: string) {
    const response = await fetch(`${SINK}/requests`);

    return ((await response.json()) as SinkRequest[]).filter((entry) => entry.path === path);
  }

  function check(name: string, detail: string) {
    console.log(`PASS ${name}: ${detail}`);
  }

  // ── 시작과 정리 ──

  /** DB와 Valkey를 비우고 sink와 API를 띄운다. */
  async function boot() {
    await prisma.$executeRawUnsafe('TRUNCATE organization, outbox_event CASCADE');
    await redis.flushdb();

    start('sink', 'tests', 'e2e/support/sink.ts', { ...sharedEnv, PORT: '4020' });
    startApiServer('api', { PORT: '3040', ALLOW_CUSTOM_WEBHOOK_HOSTS: 'true' });
    await up(`${SINK}/requests`);
    await up(`${API}/health`);
  }

  async function close() {
    await Promise.all([...children].map((child) => stop(child, 'SIGKILL')));
    await slackQueue.close();
    await webhookQueue.close();
    redis.disconnect();
    await prisma.$disconnect();
  }

  return {
    sink: SINK,
    logDir,
    prisma,
    redis,
    slackQueue,
    webhookQueue,
    boot,
    close,
    startWorker,
    startApi,
    startStrictApi,
    stop,
    until,
    request,
    call,
    sinkRequests,
    check,
  };
}
