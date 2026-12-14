import type { MemberRole } from '@naru/database';
import { type CanActivate, type ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppException } from '../common/app-exception.js';
import type { AuthedRequest } from './auth.types.js';

const MIN_ROLE = 'minRole';

/** 이 핸들러에 필요한 최소 역할. 없으면 조회는 MEMBER, 변경은 ADMIN이다. */
export const MinRole = (role: MemberRole) => SetMetadata(MIN_ROLE, role);

/** 대시보드 요청의 역할 검사. ClerkAuthGuard 다음에 둔다. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const { tenant, method } = context.switchToHttp().getRequest<AuthedRequest>();

    // 새 변경 API에 표시를 빠뜨려도 막히도록 기본값을 높게 둔다.
    const required =
      this.reflector.get<MemberRole | undefined>(MIN_ROLE, context.getHandler()) ??
      (method === 'GET' ? 'MEMBER' : 'ADMIN');

    if (!tenant || (required === 'ADMIN' && tenant.role !== 'ADMIN')) {
      throw AppException.forbidden(`This action requires the ${required} role`);
    }

    return true;
  }
}
