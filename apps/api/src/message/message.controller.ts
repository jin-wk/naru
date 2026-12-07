import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type CreateMessageInput,
  createMessageSchema,
  type ListMessagesQuery,
  listMessagesQuerySchema,
} from '@notifyhub/contracts';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { CurrentApiKey } from '../auth/auth.decorators.js';
import type { ApiKeyContext } from '../auth/auth.types.js';
import { RateLimitGuard } from '../rate-limit/rate-limit.guard.js';
import { SECURITY } from '../swagger.js';
import { IDEMPOTENCY_API_HEADER, parseIdempotencyKey } from './idempotency-header.js';
import { MessageService } from './message.service.js';

@ApiTags('Messages')
@ApiBearerAuth(SECURITY.apiKey)
@Controller('v1/messages')
@UseGuards(ApiKeyGuard, RateLimitGuard)
export class MessageController {
  constructor(private readonly messages: MessageService) {}

  /** 저장만 하고 202로 응답한다. 실제 발송은 비동기로 처리된다. */
  @ApiOperation({ summary: '메시지 발송 요청 (비동기, 202)' })
  @ApiHeader(IDEMPOTENCY_API_HEADER)
  @Post()
  @HttpCode(202)
  create(
    @CurrentApiKey() auth: ApiKeyContext,
    @Body({ schema: createMessageSchema }) body: CreateMessageInput,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.messages.create(auth, body, parseIdempotencyKey(idempotencyKey));
  }

  @ApiOperation({ summary: '최종 실패한 Delivery 수동 재시도' })
  @Post(':messageId/retry')
  @HttpCode(202)
  retry(@CurrentApiKey() auth: ApiKeyContext, @Param('messageId') messageId: string) {
    return this.messages.retry(auth, messageId);
  }

  @ApiOperation({ summary: '예약 발송 취소 (예약 시각 전에만)' })
  @Post(':messageId/cancel')
  @HttpCode(200)
  cancel(@CurrentApiKey() auth: ApiKeyContext, @Param('messageId') messageId: string) {
    return this.messages.cancel(auth, messageId);
  }

  @ApiOperation({ summary: '메시지 목록 (cursor 페이지네이션)' })
  @Get()
  list(
    @CurrentApiKey() auth: ApiKeyContext,
    @Query({ schema: listMessagesQuerySchema }) query: ListMessagesQuery,
  ) {
    return this.messages.list(auth, query);
  }

  @ApiOperation({ summary: '메시지 상세 (Delivery와 시도 이력 포함)' })
  @Get(':messageId')
  get(@CurrentApiKey() auth: ApiKeyContext, @Param('messageId') messageId: string) {
    return this.messages.get(auth, messageId);
  }
}
