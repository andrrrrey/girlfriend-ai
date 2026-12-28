-- Смена пароля завершает прежние входы: токены, выданные до этой даты, не принимаются.
ALTER TABLE "users" ADD COLUMN "sessions_revoked_at" TIMESTAMP(3);
