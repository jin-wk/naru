import { Module } from '@nestjs/common';
import { RateLimitModule } from '../rate-limit/rate-limit.module.js';
import { MessageController } from './message.controller.js';
import { MessageService } from './message.service.js';
import { ProjectMessageController } from './project-message.controller.js';

@Module({
  imports: [RateLimitModule],
  controllers: [MessageController, ProjectMessageController],
  providers: [MessageService],
})
export class MessageModule {}
