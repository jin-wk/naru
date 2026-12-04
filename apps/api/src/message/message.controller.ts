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
  idempotencyKeySchema,
  type ListMessagesQuery,
  listMessagesQuerySchema,
} from '@notifyhub/contracts';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { CurrentApiKey } from '../auth/auth.decorators.js';
import type { ApiKeyContext } from '../auth/auth.types.js';
import { AppException } from '../common/app-exception.js';
import { SECURITY } from '../swagger.js';
import { MessageService } from './message.service.js';

@ApiTags('Messages')
@ApiBearerAuth(SECURITY.apiKey)
@Controller('v1/messages')
@UseGuards(ApiKeyGuard)
export class MessageController {
  constructor(private readonly messages: MessageService) {}

  /** 저장만 하고 202로 응답한다. 실제 발송은 비동기로 처리된다. */
  @ApiOperation({ summary: '메시지 발송 요청 (비동기, 202)' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: '같은 키의 재요청은 24시간 동안 처음 응답을 그대로 돌려준다',
  })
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

function parseIdempotencyKey(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  const parsed = idempotencyKeySchema.safeParse(value);

  if (!parsed.success) {
    throw AppException.validation('Invalid Idempotency-Key header', parsed.error.issues);
  }

  return parsed.data;
}
