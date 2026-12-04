import { Module } from '@nestjs/common';
import { MessageController } from './message.controller.js';
import { MessageService } from './message.service.js';
import { ProjectMessageController } from './project-message.controller.js';

@Module({ controllers: [MessageController, ProjectMessageController], providers: [MessageService] })
export class MessageModule {}
