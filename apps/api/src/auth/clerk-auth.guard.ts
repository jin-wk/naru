import { verifyToken } from '@clerk/backend';
import { ERROR_CODES } from '@naru/contracts';
import { PrismaService } from '@naru/database';
import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../common/app-exception.js';
import type { ApiEnv } from '../config/env.js';
import type { AuthedRequest } from './auth.types.js';
import { clerkOrgFrom, resolveTenant } from './tenant.js';

/** 대시보드용 인증: Clerk JWT를 검증하고 사용자의 조직(Tenant)을 요청에 붙인다. */
@Injectable()
export class ClerkAuthGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<ApiEnv, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const secretKey = this.config.get('CLERK_SECRET_KEY', { infer: true });

    if (!secretKey) {
      // 키 미설정 시 부팅은 허용하되, 보호된 엔드포인트는 명확히 거부한다.
      throw new AppException(
        ERROR_CODES.AUTH_NOT_CONFIGURED,
        'CLERK_SECRET_KEY is not configured',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const header = request.headers.authorization;

    if (!header?.startsWith('Bearer ')) {
      throw AppException.unauthorized('Missing bearer token');
    }

    let payload: Awaited<ReturnType<typeof verifyToken>>;

    try {
      payload = await verifyToken(header.slice(7), { secretKey });
    } catch {
      throw AppException.unauthorized('Invalid token');
    }

    request.tenant = await resolveTenant(this.prisma, payload.sub, clerkOrgFrom(payload));

    return true;
  }
}
