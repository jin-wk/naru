import { Body, Controller, Get, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type CreateBatchInput, createBatchSchema } from '@notifyhub/contracts';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { CurrentApiKey } from '../auth/auth.decorators.js';
import type { ApiKeyContext } from '../auth/auth.types.js';
import { IDEMPOTENCY_API_HEADER, parseIdempotencyKey } from '../message/idempotency-header.js';
import { RateLimited } from '../rate-limit/rate-limit.decorator.js';
import { RateLimitGuard } from '../rate-limit/rate-limit.guard.js';
import { SECURITY } from '../swagger.js';
import { BatchService } from './batch.service.js';

@ApiTags('Batches')
@ApiBearerAuth(SECURITY.apiKey)
@Controller('v1/batches')
@UseGuards(ApiKeyGuard, RateLimitGuard)
export class BatchController {
  constructor(private readonly batches: BatchService) {}

  @ApiOperation({ summary: '대량 발송 요청 (받는 사람마다 Message 하나, 비동기, 202)' })
  @ApiHeader(IDEMPOTENCY_API_HEADER)
  @RateLimited('batch')
  @Post()
  @HttpCode(202)
  create(
    @CurrentApiKey() auth: ApiKeyContext,
    @Body({ schema: createBatchSchema }) body: CreateBatchInput,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.batches.create(auth, body, parseIdempotencyKey(idempotencyKey));
  }

  @ApiOperation({ summary: 'Batch 진행 상황' })
  @Get(':batchId')
  get(@CurrentApiKey() auth: ApiKeyContext, @Param('batchId') batchId: string) {
    return this.batches.get(auth, batchId);
  }

  @ApiOperation({ summary: '예약한 Batch 취소 (예약 시각 전에만)' })
  @Post(':batchId/cancel')
  @HttpCode(200)
  cancel(@CurrentApiKey() auth: ApiKeyContext, @Param('batchId') batchId: string) {
    return this.batches.cancel(auth, batchId);
  }
}
