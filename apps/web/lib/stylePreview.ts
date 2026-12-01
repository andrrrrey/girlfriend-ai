/**
 * Зацикленные видео-превью карточек графического стиля (вместо картинки).
 *
 * Файлы лежат в apps/web/public/style-previews/<код>.{mp4,jpg}: короткий ролик
 * без звука (480px, H.264, faststart) и его первый кадр — постер, пока видео грузится.
 * Код — code STYLE-опции из пака (realistic, anime, cartoon_3d); для стилей,
 * заведённых в админке без кода, — по имени.
 */

const PREVIEW_CODES = new Set(["realistic", "anime", "cartoon_3d"]);

/** Код стиля по имени — как styleClass в мигратore (seed-option-pack.ts). */
function codeFromName(name: string): string | null {
  const s = name.toLowerCase();
  if (/\b3d\b|3dcg/.test(s)) return "cartoon_3d";
  if (/\b2d\b|cartoon|мульт/.test(s)) return "cartoon_2d";
  if (/semi|полуреал/.test(s)) return "semi_realistic";
  if (/anime|аниме/.test(s)) return "anime";
  if (/real|реал|photo/.test(s)) return "realistic";
  return null;
}

export interface StylePreview {
  video: string;
  poster: string;
}

/** Видео-превью стиля или null, если для стиля ролика нет (остаётся картинка). */
export function stylePreview(opt: { code?: string | null; name?: string | null }): StylePreview | null {
  const code = (opt.code && PREVIEW_CODES.has(opt.code) ? opt.code : null) ?? (opt.name ? codeFromName(opt.name) : null);
  if (!code || !PREVIEW_CODES.has(code)) return null;
  return { video: `/style-previews/${code}.mp4`, poster: `/style-previews/${code}.jpg` };
}
