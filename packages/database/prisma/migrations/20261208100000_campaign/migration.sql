-- CreateEnum
CREATE TYPE "CampaignFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "CampaignRunStatus" AS ENUM ('CREATED', 'SKIPPED', 'FAILED');

-- CreateTable
CREATE TABLE "campaign" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "template_id" TEXT,
    "subject" TEXT,
    "text" TEXT,
    "variables" JSONB,
    "recipients" JSONB NOT NULL,
    "metadata" JSONB,
    "frequency" "CampaignFrequency" NOT NULL,
    "time" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "weekdays" INTEGER[],
    "day_of_month" INTEGER,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "next_run_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_run" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "occurrence_at" TIMESTAMP(3) NOT NULL,
    "status" "CampaignRunStatus" NOT NULL,
    "reason" TEXT,
    "detail" JSONB,
    "batch_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "campaign_next_run_at_idx" ON "campaign"("next_run_at");

-- CreateIndex
CREATE INDEX "campaign_project_id_created_at_idx" ON "campaign"("project_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "campaign_run_campaign_id_occurrence_at_idx" ON "campaign_run"("campaign_id", "occurrence_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "campaign_run_campaign_id_occurrence_at_key" ON "campaign_run"("campaign_id", "occurrence_at");

-- AddForeignKey
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_run" ADD CONSTRAINT "campaign_run_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_run" ADD CONSTRAINT "campaign_run_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "batch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

