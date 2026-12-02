import { Module } from '@nestjs/common';
import { ClerkAuthGuard } from './auth/clerk-auth.guard';
import { MeController } from './auth/me.controller';
import { HealthController } from './health/health.controller';

@Module({
  controllers: [HealthController, MeController],
  providers: [ClerkAuthGuard],
})
export class AppModule {}
