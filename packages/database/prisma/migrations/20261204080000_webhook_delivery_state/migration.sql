-- AlterEnum
ALTER TYPE "webhook_event_status" ADD VALUE 'SENDING';

-- AlterTable
ALTER TABLE "webhook_endpoint" ADD COLUMN     "deleted_at" TIMESTAMP(3),
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "webhook_event" ADD COLUMN     "locked_at" TIMESTAMP(3),
ADD COLUMN     "queue_epoch" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "retry_floor" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

