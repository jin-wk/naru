-- CreateIndex
CREATE INDEX "message_project_id_created_at_idx" ON "message"("project_id", "created_at" DESC);

