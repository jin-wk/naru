import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { CurrentApiKey } from '../auth/auth.decorators.js';
import type { ApiKeyContext } from '../auth/auth.types.js';
import { RateLimitGuard } from '../rate-limit/rate-limit.guard.js';
import { SECURITY } from '../swagger.js';
import { UsageService } from './usage.service.js';

@ApiTags('Usage')
@ApiBearerAuth(SECURITY.apiKey)
@Controller('v1/usage')
@UseGuards(ApiKeyGuard, RateLimitGuard)
export class UsageController {
  constructor(private readonly usage: UsageService) {}

  @ApiOperation({ summary: '이번 달 발송 사용량과 상한 (UTC 기준 달)' })
  @Get()
  current(@CurrentApiKey() auth: ApiKeyContext) {
    return this.usage.current(auth.organizationId);
  }
}
