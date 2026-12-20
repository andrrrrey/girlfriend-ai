-- Юридический пакет (V.L. CINTARA LIMITED, версия 17.12.2026): согласия пользователя,
-- жалобы без аккаунта, онлайн-отказ от договора, согласия при оплате.

-- Согласия пользователя
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "terms_accepted_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "terms_version" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "marketing_opt_in_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "sensitive_consent_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "sensitive_consent_version" TEXT;

-- Жалобы: без аккаунта и запросы удаления интимных изображений
ALTER TABLE "reports" ALTER COLUMN "user_id" DROP NOT NULL;
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'report';
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "content_url" TEXT;
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "reporter_name" TEXT;
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "reporter_email" TEXT;
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "signature" TEXT;
CREATE INDEX IF NOT EXISTS "reports_kind_status_idx" ON "reports"("kind", "status");

-- Платежи: просьба о раннем начале услуги и согласие на регулярные списания
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "early_performance_requested_at" TIMESTAMP(3);
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "recurring_authorized_at" TIMESTAMP(3);

-- Отказ от договора
CREATE TABLE IF NOT EXISTS "withdrawal_requests" (
    "id" UUID NOT NULL,
    "case_ref" TEXT NOT NULL,
    "user_id" UUID,
    "payment_id" UUID,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "contract_ref" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'received',
    "admin_note" TEXT,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "withdrawal_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "withdrawal_requests_case_ref_key" ON "withdrawal_requests"("case_ref");
CREATE INDEX IF NOT EXISTS "withdrawal_requests_status_received_at_idx" ON "withdrawal_requests"("status", "received_at");
CREATE INDEX IF NOT EXISTS "withdrawal_requests_user_id_idx" ON "withdrawal_requests"("user_id");
DO $$ BEGIN
  ALTER TABLE "withdrawal_requests" ADD CONSTRAINT "withdrawal_requests_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "withdrawal_requests" ADD CONSTRAINT "withdrawal_requests_payment_id_fkey"
    FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
