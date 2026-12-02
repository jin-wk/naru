import { Logger, Module, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { type PingJob, QUEUE_NAMES } from '@notifyhub/contracts';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';

@Module({})
export class QueueModule implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Queue');
  private connection?: Redis;
  private queue?: Queue<PingJob>;
  private worker?: Worker<PingJob>;

  async onApplicationBootstrap() {
    // BullMQ Worker는 maxRetriesPerRequest: null 필수
    this.connection = new Redis(process.env.VALKEY_URL ?? 'redis://localhost:6379', {
      maxRetriesPerRequest: null,
    });

    this.queue = new Queue<PingJob>(QUEUE_NAMES.maintenance, { connection: this.connection });

    this.worker = new Worker<PingJob>(
      QUEUE_NAMES.maintenance,
      async (job) => {
        if (job.name === 'ping') {
          this.logger.log(`ping job completed (sentAt=${job.data.sentAt})`);
        }
      },
      { connection: this.connection },
    );

    // Phase 1 연결 검증용 테스트 잡
    await this.queue.add('ping', { sentAt: new Date().toISOString() });
  }

  async onApplicationShutdown() {
    await this.worker?.close();
    await this.queue?.close();

    this.connection?.disconnect();
  }
}
