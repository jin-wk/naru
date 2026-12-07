import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost, Reflector } from '@nestjs/core';
import type { AuthedRequest } from '../auth/auth.types.js';
import { AppException } from '../common/app-exception.js';
import type { ApiEnv } from '../config/env.js';
import { RATE_LIMIT_CLASS, type RateLimitClass } from './rate-limit.decorator.js';
import { RateLimiter } from './rate-limiter.service.js';

/**
 * API Key별 요청 한도. 반드시 ApiKeyGuard 뒤에 둔다.
 * 가드는 본문 검증과 서비스보다 먼저 실행되므로, 거절된 요청은 아무것도 저장하지 않는다
 * (Idempotency 기록에도 남지 않아 같은 키로 다시 보내면 정상 처리된다).
 * 읽기(GET)와 쓰기(그 밖의 메서드)는 따로 세고, 대량 발송은 @RateLimited('batch')로 또 따로 센다. 한 요청은 토큰 하나이며, 대상(targets) 수는 세지 않는다.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly limiter: RateLimiter,
    private readonly config: ConfigService<ApiEnv, true>,
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<AuthedRequest>();
    const auth = request.apiKeyAuth;

    if (!auth) {
      throw AppException.unauthorized('Missing API key');
    }

    const kind =
      this.reflector.get<RateLimitClass | undefined>(RATE_LIMIT_CLASS, context.getHandler()) ??
      (request.method === 'GET' || request.method === 'HEAD' ? 'read' : 'write');
    const ratePerSec = this.config.get(
      {
        read: 'API_RATE_LIMIT_READ_PER_SEC',
        write: 'API_RATE_LIMIT_WRITE_PER_SEC',
        batch: 'API_RATE_LIMIT_BATCH_PER_SEC',
      }[kind] as 'API_RATE_LIMIT_READ_PER_SEC',
      { infer: true },
    );
    const burstSeconds = this.config.get('API_RATE_LIMIT_BURST_SECONDS', { infer: true });
    const capacity = Math.max(1, Math.ceil(ratePerSec * burstSeconds));

    const decision = await this.limiter.take(
      `rl:api-key:${auth.apiKeyId}:${kind}`,
      ratePerSec,
      capacity,
    );

    if (decision.degraded) {
      return true;
    }

    const { httpAdapter } = this.httpAdapterHost;
    const response = http.getResponse();

    // 한도(limit)는 버킷 크기, 남은 수(remaining)는 지금 보낼 수 있는 요청 수다.
    httpAdapter.setHeader(response, 'x-ratelimit-limit', String(capacity));
    httpAdapter.setHeader(response, 'x-ratelimit-remaining', String(decision.remaining));

    if (decision.allowed) {
      return true;
    }

    // Retry-After는 정수 초라서 올림하고, 0초로 보이지 않게 최소 1초로 한다.
    const retryAfterSeconds = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));

    httpAdapter.setHeader(response, 'retry-after', String(retryAfterSeconds));

    throw AppException.rateLimited(retryAfterSeconds);
  }
}
