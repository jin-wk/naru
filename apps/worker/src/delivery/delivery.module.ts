import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CircuitBreaker } from '@notifyhub/shared';
import type { WorkerEnv } from '../config/env.js';
import { ProviderModule } from '../provider/provider.module.js';
import { DeliveryProcessor } from './delivery.processor.js';
import { DeliveryWorkers } from './delivery.workers.js';

@Module({
  imports: [ProviderModule],
  providers: [
    DeliveryProcessor,
    DeliveryWorkers,
    {
      provide: CircuitBreaker,
      inject: [ConfigService],
      useFactory: (config: ConfigService<WorkerEnv, true>) =>
        new CircuitBreaker({
          failureThreshold: config.get('CIRCUIT_FAILURE_THRESHOLD', { infer: true }),
          openMs: config.get('CIRCUIT_OPEN_MS', { infer: true }),
        }),
    },
  ],
})
export class DeliveryModule {}
