import { Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module.js';
import { DeliveryModule } from './delivery/delivery.module.js';
import { OutboxModule } from './outbox/outbox.module.js';
import { QueueModule } from './queue/queue.module.js';

@Module({ imports: [DatabaseModule, QueueModule, OutboxModule, DeliveryModule] })
export class WorkerModule {}
