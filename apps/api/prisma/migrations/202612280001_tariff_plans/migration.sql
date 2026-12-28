-- Тарифы: код набора, выдача токенов порциями (годовой тариф — раз в 30 дней)
-- и отмена прежнего автопродления при смене тарифа.
ALTER TABLE "billing_products" ADD COLUMN "code" TEXT;
ALTER TABLE "billing_products" ADD COLUMN "credit_grants" INTEGER NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX "billing_products_code_key" ON "billing_products"("code");

ALTER TABLE "payments" ADD COLUMN "credit_grants" INTEGER NOT NULL DEFAULT 1;

CREATE TABLE "credit_grant_schedules" (
  "id" UUID NOT NULL,
  "payment_id" UUID NOT NULL,
  "transaction_id" UUID NOT NULL,
  "credits" INTEGER NOT NULL,
  "remaining" INTEGER NOT NULL,
  "next_at" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "credit_grant_schedules_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "credit_grant_schedules_transaction_id_key" ON "credit_grant_schedules"("transaction_id");
CREATE INDEX "credit_grant_schedules_status_next_at_idx" ON "credit_grant_schedules"("status", "next_at");
ALTER TABLE "credit_grant_schedules" ADD CONSTRAINT "credit_grant_schedules_payment_id_fkey"
  FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "subscription_cancellations" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "external_subscription_id" TEXT NOT NULL,
  "done_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "subscription_cancellations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "subscription_cancellations_provider_external_subscription_i_key"
  ON "subscription_cancellations"("provider", "external_subscription_id");
CREATE INDEX "subscription_cancellations_done_at_idx" ON "subscription_cancellations"("done_at");
