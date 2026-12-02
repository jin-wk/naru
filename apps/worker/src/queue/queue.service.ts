import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  type ChannelType,
  DELIVERY_QUEUE_BY_CHANNEL,
  type SendDeliveryJob,
} from '@notifyhub/contracts';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

@Injectable()
export class QueueService implements OnApplicationShutdown {
  /** BullMQ Worker는 maxRetriesPerRequest: null 이 필수다. */
  readonly connection = new Redis(process.env.VALKEY_URL ?? 'redis://localhost:6379', {
    maxRetriesPerRequest: null,
  });

  private readonly queues = new Map<ChannelType, Queue<SendDeliveryJob>>(
    (Object.entries(DELIVERY_QUEUE_BY_CHANNEL) as [ChannelType, string][]).map(([type, name]) => [
      type,
      new Queue<SendDeliveryJob>(name, { connection: this.connection }),
    ]),
  );

  forChannel(type: ChannelType): Queue<SendDeliveryJob> {
    const queue = this.queues.get(type);

    if (!queue) {
      throw new Error(`No delivery queue for channel type ${type}`);
    }

    return queue;
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));

    this.connection.disconnect();
  }
}
