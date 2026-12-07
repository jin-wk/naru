import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { ROOT_ENV_FILE } from '@notifyhub/shared';
import { AnalyticsModule } from './analytics/analytics.module.js';
import { ApiKeyModule } from './api-key/api-key.module.js';
import { BatchModule } from './batch/batch.module.js';
import { CampaignModule } from './campaign/campaign.module.js';
import { ChannelModule } from './channel/channel.module.js';
import { AllExceptionsFilter } from './common/all-exceptions.filter.js';
import { createValidationPipe } from './common/validation.pipe.js';
import { apiEnvSchema } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health/health.controller.js';
import { MessageModule } from './message/message.module.js';
import { OrganizationModule } from './organization/organization.module.js';
import { ProjectModule } from './project/project.module.js';
import { TemplateModule } from './template/template.module.js';
import { UsageModule } from './usage/usage.module.js';
import { WebhookModule } from './webhook/webhook.module.js';

@Module({
  imports: [
    // 루트 .env를 읽고 부팅 시 검증한다. 이미 설정된 환경 변수가 우선한다.
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ROOT_ENV_FILE,
      validationSchema: apiEnvSchema,
    }),
    DatabaseModule,
    OrganizationModule,
    ProjectModule,
    ApiKeyModule,
    ChannelModule,
    TemplateModule,
    AnalyticsModule,
    BatchModule,
    CampaignModule,
    UsageModule,
    MessageModule,
    WebhookModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_PIPE, useFactory: createValidationPipe },
  ],
})
export class AppModule {}
