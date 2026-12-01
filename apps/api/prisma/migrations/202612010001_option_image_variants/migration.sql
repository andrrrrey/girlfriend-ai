-- Картинки вариантов под стиль генерации (реализм и т.п.): {"realism": {"thumb", "full"}}.
ALTER TABLE "character_options" ADD COLUMN IF NOT EXISTS "image_variants" JSONB;
ALTER TABLE "appearance_options" ADD COLUMN IF NOT EXISTS "image_variants" JSONB;
ALTER TABLE "pose_options" ADD COLUMN IF NOT EXISTS "image_variants" JSONB;
ALTER TABLE "scene_options" ADD COLUMN IF NOT EXISTS "image_variants" JSONB;
ALTER TABLE "camera_options" ADD COLUMN IF NOT EXISTS "image_variants" JSONB;
