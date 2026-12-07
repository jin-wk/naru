import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ROOT_ENV_FILE } from '@notifyhub/shared';
import { CampaignModule } from './campaign/campaign.module.js';
import { workerEnvSchema } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { DeliveryModule } from './delivery/delivery.module.js';
import { OutboxModule } from './outbox/outbox.module.js';
import { QueueModule } from './queue/queue.module.js';
import { ReconcilerModule } from './reconciler/reconciler.module.js';
import { WebhookModule } from './webhook/webhook.module.js';

@Module({
  imports: [
    // 루트 .env를 읽고 부팅 시 검증한다. 이미 설정된 환경 변수가 우선한다.
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ROOT_ENV_FILE,
      validationSchema: workerEnvSchema,
    }),
    DatabaseModule,
    QueueModule,
    OutboxModule,
    CampaignModule,
    DeliveryModule,
    ReconcilerModule,
    WebhookModule,
  ],
})
export class WorkerModule {}
