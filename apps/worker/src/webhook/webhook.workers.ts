import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type DeliverWebhookJob, QUEUE_NAMES } from '@notifyhub/contracts';
import { Worker } from 'bullmq';
import type { WorkerEnv } from '../config/env.js';
import { QueueService } from '../queue/queue.service.js';
import { WebhookProcessor } from './webhook.processor.js';

/** Webhook은 발송과 다른 큐를 써서, 느린 고객 서버가 메시지 발송을 막지 않게 한다. */
@Injectable()
export class WebhookWorkers implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('WebhookWorkers');
  private worker?: Worker<DeliverWebhookJob>;

  constructor(
    private readonly queues: QueueService,
    private readonly processor: WebhookProcessor,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  onApplicationBootstrap(): void {
    this.worker = new Worker<DeliverWebhookJob>(
      QUEUE_NAMES.webhook,
      (job) => this.processor.process(job),
      {
        connection: this.queues.connection,
        concurrency: this.config.get('WEBHOOK_CONCURRENCY', { infer: true }),
      },
    );

    this.worker.on('error', (error) => this.logger.error(error.message));
    this.worker.on('failed', (job, error) =>
      this.logger.error(`job ${job?.id} failed: ${error.message}`),
    );

    this.logger.log('Started webhook worker');
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
