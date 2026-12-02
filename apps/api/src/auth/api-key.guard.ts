import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { PrismaService } from '@notifyhub/database';
import { parseApiKey, verifySecret } from '../api-key/api-key.util.js';
import { AppException } from '../common/app-exception.js';
import type { AuthedRequest } from './auth.types.js';

const LAST_USED_UPDATE_INTERVAL_MS = 60_000;

/** SDK/REST 호출용 인증: Authorization: Bearer nh_live_... */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const header = request.headers.authorization;

    if (!header?.startsWith('Bearer ')) {
      throw AppException.unauthorized('Missing API key');
    }

    const parsed = parseApiKey(header.slice(7));

    if (!parsed) {
      throw AppException.unauthorized('Invalid API key');
    }

    const apiKey = await this.prisma.apiKey.findUnique({ where: { prefix: parsed.prefix } });
    const now = new Date();

    const valid =
      apiKey !== null &&
      verifySecret(parsed.secret, apiKey.secretHash) &&
      apiKey.revokedAt === null &&
      (apiKey.expiresAt === null || apiKey.expiresAt > now);

    if (!apiKey || !valid) {
      throw AppException.unauthorized('Invalid API key');
    }

    request.apiKeyAuth = {
      apiKeyId: apiKey.id,
      organizationId: apiKey.organizationId,
      projectId: apiKey.projectId,
    };

    // 요청마다 쓰기가 발생하지 않도록 일정 간격으로만 갱신한다.
    if (
      !apiKey.lastUsedAt ||
      now.getTime() - apiKey.lastUsedAt.getTime() > LAST_USED_UPDATE_INTERVAL_MS
    ) {
      await this.prisma.apiKey.update({ where: { id: apiKey.id }, data: { lastUsedAt: now } });
    }

    return true;
  }
}
