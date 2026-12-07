import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { ApiEnv } from '../config/env.js';

/**
 * 토큰 버킷. 한 번의 호출로 채우고, 하나를 꺼내고, 결과를 돌려준다.
 * 시각은 Valkey의 TIME으로 읽어서 API 서버가 여러 대여도 같은 기준을 쓴다.
 * 반환: [허용(1/0), 남은 토큰(정수), 다음 토큰까지 기다릴 ms]
 */
const TOKEN_BUCKET = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local perMs = tonumber(ARGV[1]) / 1000
local capacity = tonumber(ARGV[2])

local state = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = tonumber(state[1])
local at = tonumber(state[2])

if tokens == nil then
  tokens = capacity
  at = now
end

tokens = math.min(capacity, tokens + math.max(0, now - at) * perMs)

local allowed = 0
local wait = 0

if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
else
  wait = math.ceil((1 - tokens) / perMs)
end

redis.call('HSET', KEYS[1], 'tokens', tokens, 'at', now)
-- 가득 찰 때까지 걸리는 시간이 지나면 처음 상태와 같으므로 지워도 된다.
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / perMs) + 1000)

return { allowed, math.floor(tokens), wait }
`;

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
  /** Valkey에 닿지 못해 한도를 확인하지 못했다. 요청은 통과시킨다. */
  degraded: boolean;
}

type BucketClient = Redis & {
  takeToken(key: string, ratePerSec: number, capacity: number): Promise<[number, number, number]>;
};

const WARN_INTERVAL_MS = 10_000;

/**
 * 요청 한도는 보호 장치라서, Valkey가 끊겼을 때 발송까지 막지 않는다(fail-open).
 * 명령은 빨리 실패하게 두어(오프라인 큐 없음, 짧은 시간 제한) 요청이 쌓이지 않는다.
 */
@Injectable()
export class RateLimiter implements OnModuleDestroy {
  private readonly logger = new Logger(RateLimiter.name);
  private readonly redis: BucketClient;
  private lastWarnAt = 0;

  constructor(config: ConfigService<ApiEnv, true>) {
    const redis = new Redis(config.get('VALKEY_URL', { infer: true }), {
      enableOfflineQueue: false,
      commandTimeout: 200,
      connectTimeout: 1000,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => Math.min(times * 200, 3000),
    });

    redis.defineCommand('takeToken', { numberOfKeys: 1, lua: TOKEN_BUCKET });
    // 처리하지 않으면 연결 오류가 프로세스 예외가 된다.
    redis.on('error', (error) => this.warn(error));

    this.redis = redis as BucketClient;
  }

  async take(key: string, ratePerSec: number, capacity: number): Promise<RateLimitDecision> {
    try {
      const [allowed, remaining, retryAfterMs] = await this.redis.takeToken(
        key,
        ratePerSec,
        capacity,
      );

      return { allowed: allowed === 1, remaining, retryAfterMs, degraded: false };
    } catch (error) {
      this.warn(error);

      return { allowed: true, remaining: capacity, retryAfterMs: 0, degraded: true };
    }
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }

  /** 끊긴 동안 요청마다 로그가 쌓이지 않게 간격을 둔다. */
  private warn(error: unknown): void {
    const now = Date.now();

    if (now - this.lastWarnAt < WARN_INTERVAL_MS) {
      return;
    }

    this.lastWarnAt = now;
    this.logger.warn(
      `Rate limit check skipped (requests are allowed): ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
