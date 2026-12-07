-- AlterTable
ALTER TABLE "message" ADD COLUMN     "batch_id" TEXT,
ADD COLUMN     "batch_index" INTEGER;

-- CreateTable
CREATE TABLE "batch" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "template_id" TEXT,
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "variables" JSONB,
    "recipients" JSONB NOT NULL,
    "metadata" JSONB,
    "scheduled_at" TIMESTAMP(3),
    "total" INTEGER NOT NULL,
    "expanded_count" INTEGER NOT NULL DEFAULT 0,
    "canceled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "batch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "batch_project_id_created_at_idx" ON "batch"("project_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "message_batch_id_batch_index_key" ON "message"("batch_id", "batch_index");

-- AddForeignKey
ALTER TABLE "message" ADD CONSTRAINT "message_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batch" ADD CONSTRAINT "batch_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
