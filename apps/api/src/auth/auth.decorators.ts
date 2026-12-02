import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { AppException } from '../common/app-exception.js';
import type { ApiKeyContext, AuthedRequest, TenantContext } from './auth.types.js';

export const CurrentTenant = createParamDecorator(
  (_data: unknown, context: ExecutionContext): TenantContext => {
    const tenant = context.switchToHttp().getRequest<AuthedRequest>().tenant;

    if (!tenant) {
      throw AppException.unauthorized('Not authenticated');
    }

    return tenant;
  },
);

export const CurrentApiKey = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ApiKeyContext => {
    const apiKeyAuth = context.switchToHttp().getRequest<AuthedRequest>().apiKeyAuth;

    if (!apiKeyAuth) {
      throw AppException.unauthorized('Not authenticated');
    }

    return apiKeyAuth;
  },
);
