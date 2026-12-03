-- Пакет «по умолчанию»: выбран заранее на странице покупки токенов / Premium.
-- Один на тип продукта (credits | premium) — это держит PaymentsAdminService.
ALTER TABLE "billing_products" ADD COLUMN IF NOT EXISTS "is_default" BOOLEAN NOT NULL DEFAULT false;
