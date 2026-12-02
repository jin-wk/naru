import { Module } from '@nestjs/common';
import { ClerkAuthGuard } from './auth/clerk-auth.guard.js';
import { MeController } from './auth/me.controller.js';
import { HealthController } from './health/health.controller.js';

@Module({
  controllers: [HealthController, MeController],
  providers: [ClerkAuthGuard],
})
export class AppModule {}
