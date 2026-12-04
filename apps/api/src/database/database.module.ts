import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@notifyhub/database';
import type { ApiEnv } from '../config/env.js';

@Global()
@Module({
  providers: [
    {
      provide: PrismaService,
      useFactory: (config: ConfigService<ApiEnv, true>) =>
        new PrismaService(config.get('DATABASE_URL', { infer: true })),
      inject: [ConfigService],
    },
  ],
  exports: [PrismaService],
})
export class DatabaseModule {}
