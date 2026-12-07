import { Module } from '@nestjs/common';
import { CampaignScheduler } from './campaign-scheduler.js';

@Module({ providers: [CampaignScheduler] })
export class CampaignModule {}
