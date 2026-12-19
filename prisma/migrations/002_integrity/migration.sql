BEGIN;
-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "providerPaymentId" TEXT;

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Otp_email_createdAt_idx" ON "Otp"("email", "createdAt");

-- CreateIndex
CREATE INDEX "Session_userId_isActive_expiresAt_idx" ON "Session"("userId", "isActive", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_providerPaymentId_key" ON "Order"("providerPaymentId");

-- CreateIndex
CREATE INDEX "Order_userId_createdAt_idx" ON "Order"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "PackageFile_packageId_sortOrder_idx" ON "PackageFile"("packageId", "sortOrder");

CREATE UNIQUE INDEX "completed_material" ON "Order" ("userId","materialId") WHERE status='COMPLETED';
CREATE UNIQUE INDEX "completed_package" ON "Order" ("userId","packageId") WHERE status='COMPLETED';
ALTER TABLE "Order" ADD CONSTRAINT one_item CHECK (num_nonnulls("materialId","packageId") = 1) NOT VALID;
ALTER TABLE "Order" ADD CONSTRAINT valid_amount CHECK (amount >= 0 AND amount < 'Infinity'::float8) NOT VALID;
COMMIT;
