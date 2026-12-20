BEGIN;
ALTER TABLE "Notification"
    ADD COLUMN "category" TEXT NOT NULL DEFAULT 'GENERAL',
    ADD COLUMN "eventKey" TEXT,
    ADD COLUMN "referenceId" TEXT,
    ADD COLUMN "actionUrl" TEXT,
    ADD COLUMN "readAt" TIMESTAMP(3);

-- PostgreSQL permits multiple NULL keys, preserving all historical rows.
CREATE UNIQUE INDEX "Notification_userId_eventKey_key" ON "Notification" ("userId", "eventKey");
CREATE INDEX "Notification_userId_isRead_createdAt_idx" ON "Notification" ("userId", "isRead", "createdAt");
CREATE INDEX "Notification_userId_category_createdAt_idx" ON "Notification" ("userId", "category", "createdAt");
COMMIT;
