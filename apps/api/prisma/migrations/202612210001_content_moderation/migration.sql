-- Модерация контента: модератор скрывает персонажей, фото и видео, затем возвращает или удаляет.
ALTER TABLE "characters"
  ADD COLUMN IF NOT EXISTS "hidden_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "hidden_by" UUID,
  ADD COLUMN IF NOT EXISTS "hidden_reason" TEXT;

ALTER TABLE "ai_jobs"
  ADD COLUMN IF NOT EXISTS "hidden_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "hidden_by" UUID,
  ADD COLUMN IF NOT EXISTS "hidden_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "removed_at" TIMESTAMP(3);

ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "hidden_at" TIMESTAMP(3);

-- Скрытого мало — частичные индексы для списка «Скрытые».
CREATE INDEX IF NOT EXISTS "characters_hidden_at_idx" ON "characters" ("hidden_at") WHERE "hidden_at" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "ai_jobs_hidden_at_idx" ON "ai_jobs" ("hidden_at") WHERE "hidden_at" IS NOT NULL;
