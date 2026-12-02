import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  type CreateMessageInput,
  createMessageSchema,
  type ListMessagesQuery,
  listMessagesQuerySchema,
} from '@notifyhub/contracts';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { CurrentApiKey } from '../auth/auth.decorators.js';
import type { ApiKeyContext } from '../auth/auth.types.js';
import { MessageService } from './message.service.js';

@Controller('v1/messages')
@UseGuards(ApiKeyGuard)
export class MessageController {
  constructor(private readonly messages: MessageService) {}

  /** 저장만 하고 202로 응답한다. 실제 발송은 비동기로 처리된다. */
  @Post()
  @HttpCode(202)
  create(
    @CurrentApiKey() auth: ApiKeyContext,
    @Body({ schema: createMessageSchema }) body: CreateMessageInput,
  ) {
    return this.messages.create(auth, body);
  }

  @Get()
  list(
    @CurrentApiKey() auth: ApiKeyContext,
    @Query({ schema: listMessagesQuerySchema }) query: ListMessagesQuery,
  ) {
    return this.messages.list(auth, query);
  }

  @Get(':messageId')
  get(@CurrentApiKey() auth: ApiKeyContext, @Param('messageId') messageId: string) {
    return this.messages.get(auth, messageId);
  }
}
