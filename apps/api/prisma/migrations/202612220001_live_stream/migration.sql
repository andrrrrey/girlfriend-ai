-- Прямой эфир (/live): настройки из админки, сессии трансляции и сообщения чата зрителей.
CREATE TABLE "live_stream_settings" (
  "id" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "relay_base_url" TEXT NOT NULL DEFAULT '',
  "relay_token_enc" TEXT,
  "stream_path" TEXT NOT NULL,
  "flv_url" TEXT NOT NULL DEFAULT '',
  "hls_url" TEXT NOT NULL DEFAULT '',
  "character_id" UUID,
  "updated_by" UUID,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "live_stream_settings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "live_stream_sessions" (
  "id" UUID NOT NULL,
  "character_id" UUID NOT NULL,
  "stream_path" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'live',
  "started_at" TIMESTAMP(3) NOT NULL,
  "ended_at" TIMESTAMP(3),
  CONSTRAINT "live_stream_sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "live_chat_messages" (
  "seq" SERIAL NOT NULL,
  "id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "username" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "live_chat_messages_pkey" PRIMARY KEY ("seq")
);

CREATE INDEX "live_stream_sessions_status_started_at_idx" ON "live_stream_sessions" ("status", "started_at");
CREATE UNIQUE INDEX "live_chat_messages_id_key" ON "live_chat_messages" ("id");
CREATE INDEX "live_chat_messages_session_id_seq_idx" ON "live_chat_messages" ("session_id", "seq");
CREATE INDEX "live_chat_messages_created_at_idx" ON "live_chat_messages" ("created_at");
CREATE INDEX "live_chat_messages_user_id_idx" ON "live_chat_messages" ("user_id");

ALTER TABLE "live_stream_sessions" ADD CONSTRAINT "live_stream_sessions_character_id_fkey"
  FOREIGN KEY ("character_id") REFERENCES "characters"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "live_chat_messages" ADD CONSTRAINT "live_chat_messages_session_id_fkey"
  FOREIGN KEY ("session_id") REFERENCES "live_stream_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "live_chat_messages" ADD CONSTRAINT "live_chat_messages_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "live_stream_settings" ADD CONSTRAINT "live_stream_settings_character_id_fkey"
  FOREIGN KEY ("character_id") REFERENCES "characters"("id") ON DELETE SET NULL ON UPDATE CASCADE;
