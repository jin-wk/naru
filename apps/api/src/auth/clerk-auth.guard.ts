import { verifyToken } from '@clerk/backend';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { NodeRequest } from '@nestjs/platform-node';

export interface AuthUser {
  userId: string;
  orgId?: string;
}

@Injectable()
export class ClerkAuthGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const secretKey = process.env.CLERK_SECRET_KEY;
    if (!secretKey) {
      // 키 미설정 시 부팅은 허용하되, 보호된 엔드포인트는 명확히 거부한다.
      throw new ServiceUnavailableException('CLERK_SECRET_KEY is not configured');
    }

    const req = context.switchToHttp().getRequest<NodeRequest & { auth?: AuthUser }>();
    const header = req.headers.authorization;

    if (!header?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing bearer token');
    }

    try {
      const payload = await verifyToken(header.slice(7), { secretKey });

      req.auth = { userId: payload.sub, orgId: payload.org_id as string | undefined };

      return true;
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
  }
}
