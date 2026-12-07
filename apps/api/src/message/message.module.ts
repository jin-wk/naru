import { Module } from '@nestjs/common';
import { RateLimitModule } from '../rate-limit/rate-limit.module.js';
import { UsageModule } from '../usage/usage.module.js';
import { MessageController } from './message.controller.js';
import { MessageService } from './message.service.js';
import { ProjectMessageController } from './project-message.controller.js';

@Module({
  imports: [RateLimitModule, UsageModule],
  controllers: [MessageController, ProjectMessageController],
  providers: [MessageService],
})
export class MessageModule {}
