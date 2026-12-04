import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type ChannelType,
  DELIVERY_QUEUE_BY_CHANNEL,
  type DeliverWebhookJob,
  QUEUE_NAMES,
  type SendDeliveryJob,
} from '@notifyhub/contracts';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { WorkerEnv } from '../config/env.js';

@Injectable()
export class QueueService implements OnApplicationShutdown {
  readonly connection: Redis;
  readonly webhooks: Queue<DeliverWebhookJob>;

  private readonly queues: Map<ChannelType, Queue<SendDeliveryJob>>;

  constructor(config: ConfigService<WorkerEnv, true>) {
    // BullMQ Worker는 maxRetriesPerRequest: null 이 필수다.
    this.connection = new Redis(config.get('VALKEY_URL', { infer: true }), {
      maxRetriesPerRequest: null,
    });

    const entries = Object.entries(DELIVERY_QUEUE_BY_CHANNEL) as [ChannelType, string][];

    this.queues = new Map(
      entries.map(([type, name]) => [
        type,
        new Queue<SendDeliveryJob>(name, { connection: this.connection }),
      ]),
    );
    this.webhooks = new Queue<DeliverWebhookJob>(QUEUE_NAMES.webhook, {
      connection: this.connection,
    });
  }

  forChannel(type: ChannelType): Queue<SendDeliveryJob> {
    const queue = this.queues.get(type);

    if (!queue) {
      throw new Error(`No delivery queue for channel type ${type}`);
    }

    return queue;
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([...this.queues.values(), this.webhooks].map((queue) => queue.close()));

    this.connection.disconnect();
  }
}
