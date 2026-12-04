import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DELIVERY_QUEUE_BY_CHANNEL, type SendDeliveryJob } from '@notifyhub/contracts';
import { Worker } from 'bullmq';
import type { WorkerEnv } from '../config/env.js';
import { QueueService } from '../queue/queue.service.js';
import { DeliveryProcessor } from './delivery.processor.js';

/** Provider별 큐마다 BullMQ Worker를 하나씩 띄운다. 동시성은 환경 변수로 조절한다. */
@Injectable()
export class DeliveryWorkers implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('DeliveryWorkers');
  private workers: Worker<SendDeliveryJob>[] = [];

  constructor(
    private readonly queues: QueueService,
    private readonly processor: DeliveryProcessor,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  onApplicationBootstrap(): void {
    const concurrency = this.config.get('DELIVERY_CONCURRENCY', { infer: true });

    this.workers = Object.values(DELIVERY_QUEUE_BY_CHANNEL).map((queueName) => {
      const worker = new Worker<SendDeliveryJob>(queueName, (job) => this.processor.process(job), {
        connection: this.queues.connection,
        concurrency,
      });

      worker.on('error', (error) => this.logger.error(`${queueName}: ${error.message}`));
      worker.on('failed', (job, error) =>
        this.logger.error(`${queueName} job ${job?.id} failed: ${error.message}`),
      );

      return worker;
    });

    this.logger.log(`Started ${this.workers.length} delivery workers (concurrency ${concurrency})`);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.close()));
  }
}
