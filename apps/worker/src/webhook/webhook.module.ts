import { Module } from '@nestjs/common';
import { WebhookProcessor } from './webhook.processor.js';
import { WebhookWorkers } from './webhook.workers.js';

@Module({ providers: [WebhookProcessor, WebhookWorkers] })
export class WebhookModule {}
