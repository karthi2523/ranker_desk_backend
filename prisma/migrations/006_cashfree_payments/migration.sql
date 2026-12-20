BEGIN;
-- Non-destructive migration for Cashfree PG support; preserves all existing PhonePe/Razorpay/Free orders.
ALTER TABLE "Order" ADD COLUMN "paymentSessionId" TEXT;
CREATE INDEX "Order_provider_status_idx" ON "Order"("provider", "status");
COMMIT;
