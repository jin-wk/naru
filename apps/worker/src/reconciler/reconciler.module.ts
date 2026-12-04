import { Module } from '@nestjs/common';
import { WebhookRecovery } from '../webhook/webhook-recovery.js';
import { Reconciler } from './reconciler.js';

@Module({ providers: [Reconciler, WebhookRecovery] })
export class ReconcilerModule {}
