/**
 * Картинка варианта генерации с учётом выбранного стиля.
 *
 * У вариантов из пака может быть своя картинка под стиль генерации
 * (imageVariantUrls["realism"] — фотореализм). Когда пользователь выбрал стиль
 * с таким generationStyle, показываем её; если для варианта её нет — основную.
 */
import type { OptionImageVariantUrls } from "./api";

export interface OptionWithImages {
  imageUrl?: string | null;
  imageThumbUrl?: string | null;
  imageFullUrl?: string | null;
  imageVariantUrls?: OptionImageVariantUrls | null;
}

/** Превью варианта (для карточек). */
export function optionThumb(opt: OptionWithImages, generationStyle?: string | null): string | null {
  const v = generationStyle ? opt.imageVariantUrls?.[generationStyle] : undefined;
  return v?.thumbUrl || v?.fullUrl || opt.imageThumbUrl || opt.imageUrl || null;
}

/** Полноразмерная картинка варианта. */
export function optionFull(opt: OptionWithImages, generationStyle?: string | null): string | null {
  const v = generationStyle ? opt.imageVariantUrls?.[generationStyle] : undefined;
  return v?.fullUrl || v?.thumbUrl || opt.imageFullUrl || opt.imageThumbUrl || opt.imageUrl || null;
}

/** generationStyle выбранного стиля персонажа по его имени (STYLE-опции из каталога). */
export function styleGenerationStyle(
  styles: { category?: string; name: string; generationStyle?: string | null }[],
  styleName?: string | null,
): string | null {
  if (!styleName) return null;
  return styles.find((o) => (o.category === undefined || o.category === "STYLE") && o.name === styleName)?.generationStyle || null;
}
