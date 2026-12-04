import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type ChannelType,
  DELIVERY_QUEUE_BY_CHANNEL,
  type SendDeliveryJob,
} from '@notifyhub/contracts';
import { Worker } from 'bullmq';
import type { WorkerEnv } from '../config/env.js';
import { QueueService } from '../queue/queue.service.js';
import { DeliveryProcessor } from './delivery.processor.js';

const RATE_LIMIT_KEY = {
  EMAIL: 'RATE_LIMIT_EMAIL_PER_SEC',
  SLACK: 'RATE_LIMIT_SLACK_PER_SEC',
  DISCORD: 'RATE_LIMIT_DISCORD_PER_SEC',
  TELEGRAM: 'RATE_LIMIT_TELEGRAM_PER_SEC',
} as const satisfies Record<ChannelType, keyof WorkerEnv>;

/** Provider별 큐마다 BullMQ Worker를 하나씩 띄운다. 동시성과 발송 한도는 환경 변수로 조절한다. */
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

    const queues = Object.entries(DELIVERY_QUEUE_BY_CHANNEL) as [ChannelType, string][];

    this.workers = queues.map(([type, queueName]) => {
      const worker = new Worker<SendDeliveryJob>(
        queueName,
        (job, token) => this.processor.process(job, token),
        {
          connection: this.queues.connection,
          concurrency,
          // 한도는 큐 단위로 Valkey에 저장되어 Worker를 늘려도 합산해서 적용된다.
          limiter: { max: this.config.get(RATE_LIMIT_KEY[type], { infer: true }), duration: 1000 },
        },
      );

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
