// reliability.ts가 만들어 각 시나리오에 넘기는 실행 환경의 타입.
// 시나리오는 필요한 것만 Pick<Harness, ...>로 받는다.
import type { ChildProcess } from 'node:child_process';
import type { createPrismaClient } from '@naru/database';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

// 응답 본문은 엔드포인트마다 모양이 다르고 시나리오의 assert가 실행 중에 확인하므로 타입을 두지 않는다.
// biome-ignore lint/suspicious/noExplicitAny: 위의 이유로 응답 본문에만 허용한다.
export type Body = any;

export type Env = Record<string, string | undefined>;

export interface RequestOptions {
  /** API Key. 없으면 대시보드 사용자(가짜 Clerk 가드)로 요청한다. */
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
  method?: string;
  base?: string;
}

/** sink가 받은 요청 */
export interface SinkRequest {
  at: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

export interface ApiProcess {
  child: ChildProcess;
  url: string;
}

type Truthy<T> = Exclude<T, false | 0 | '' | null | undefined>;

export interface Harness {
  call(path: string, options?: RequestOptions): Promise<Body>;
  request(path: string, options?: RequestOptions): Promise<{ status: number; body: Body }>;
  check(name: string, detail: string): void;
  /** probe가 참인 값을 돌려줄 때까지 기다린다. */
  until<T>(label: string, probe: () => Promise<T>, timeoutMs?: number): Promise<Truthy<T>>;
  prisma: ReturnType<typeof createPrismaClient>;
  redis: Redis;
  slackQueue: Queue;
  webhookQueue: Queue;
  sink: string;
  sinkRequests(path: string): Promise<SinkRequest[]>;
  startWorker(overrides?: Env, port?: string): Promise<ChildProcess>;
  startApi(overrides: Env, port: string): Promise<ApiProcess>;
  startStrictApi(): Promise<ApiProcess>;
  stop(child: ChildProcess, signal?: NodeJS.Signals): Promise<void>;
}
