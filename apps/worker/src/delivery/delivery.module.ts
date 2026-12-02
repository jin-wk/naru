import { Module } from '@nestjs/common';
import { ProviderModule } from '../provider/provider.module.js';
import { DeliveryProcessor } from './delivery.processor.js';
import { DeliveryWorkers } from './delivery.workers.js';

@Module({
  imports: [ProviderModule],
  providers: [DeliveryProcessor, DeliveryWorkers],
})
export class DeliveryModule {}
