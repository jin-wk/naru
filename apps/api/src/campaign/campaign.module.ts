import { Module } from '@nestjs/common';
import { CampaignService } from './campaign.service.js';
import { ProjectCampaignController } from './project-campaign.controller.js';

@Module({
  controllers: [ProjectCampaignController],
  providers: [CampaignService],
})
export class CampaignModule {}
