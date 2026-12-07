import { Module } from '@nestjs/common';
import { RateLimitModule } from '../rate-limit/rate-limit.module.js';
import { BatchController } from './batch.controller.js';
import { BatchService } from './batch.service.js';

@Module({ imports: [RateLimitModule], controllers: [BatchController], providers: [BatchService] })
export class BatchModule {}
