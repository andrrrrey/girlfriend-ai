-- Игры-свидания: реестр установленных игр и прогресс игроков.
CREATE TABLE IF NOT EXISTS "games" (
    "id" TEXT NOT NULL,
    "active_version" TEXT NOT NULL,
    "prev_version" TEXT,
    "title" JSONB NOT NULL,
    "manifest" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "imported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "games_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "game_progress" (
    "user_id" UUID NOT NULL,
    "game_id" TEXT NOT NULL,
    "collection" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "game_progress_pkey" PRIMARY KEY ("user_id", "game_id")
);

DO $$ BEGIN
  ALTER TABLE "game_progress" ADD CONSTRAINT "game_progress_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "game_progress" ADD CONSTRAINT "game_progress_game_id_fkey"
    FOREIGN KEY ("game_id") REFERENCES "games"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
