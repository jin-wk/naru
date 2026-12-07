import { Module } from '@nestjs/common';
import { RateLimitModule } from '../rate-limit/rate-limit.module.js';
import { UsageModule } from '../usage/usage.module.js';
import { BatchController } from './batch.controller.js';
import { BatchService } from './batch.service.js';
import { ProjectBatchController } from './project-batch.controller.js';

@Module({
  imports: [RateLimitModule, UsageModule],
  controllers: [BatchController, ProjectBatchController],
  providers: [BatchService],
})
export class BatchModule {}
