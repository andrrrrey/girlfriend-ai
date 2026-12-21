/**
 * Короткое описание персонажа для карточек и профиля.
 *
 * У персонажей из админки описание лежит в `personality.description`/`bio`,
 * а у созданных пользователями через мастер этих полей нет: там есть
 * SEO-описание (`personality.seo.bio`, генерируется в фоне после создания)
 * и бэкстори (`lifeStory`, `childhoodMemory`). Берём первое непустое.
 */
export function characterDescription(personality: unknown): string {
  const p = (personality && typeof personality === "object" ? personality : {}) as Record<string, unknown>;
  const seo = (p["seo"] && typeof p["seo"] === "object" ? p["seo"] : {}) as Record<string, unknown>;
  const candidates = [p["description"], p["bio"], seo["bio"], p["lifeStory"], p["childhoodMemory"]];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  return "";
}

/** Длина описания на карточке: 2–3 строки, без обрыва на полуслове. */
const CARD_TEXT_MAX = 120;

/** Обрезает текст по границе предложения, а если первое предложение длинное — по слову. */
export function shortenText(text: string, max: number = CARD_TEXT_MAX): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const head = clean.slice(0, max + 1);
  const sentenceEnd = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  // Слишком короткий кусок («Leila is 23.») ничего не рассказывает — тогда режем по слову.
  if (sentenceEnd >= max * 0.4) return head.slice(0, sentenceEnd + 1);
  const space = head.lastIndexOf(" ");
  return `${head.slice(0, space > 0 ? space : max).replace(/[\s,;:—–-]+$/, "")}…`;
}

/**
 * Короткое описание для карточки в каталоге: специально написанный текст
 * (`shortDescription` у официальных, `seo.short` у сгенерированных), а если его
 * нет — начало полного описания. Полный текст остаётся в профиле.
 */
export function characterCardDescription(personality: unknown): string {
  const p = (personality && typeof personality === "object" ? personality : {}) as Record<string, unknown>;
  const seo = (p["seo"] && typeof p["seo"] === "object" ? p["seo"] : {}) as Record<string, unknown>;
  for (const c of [p["shortDescription"], seo["short"]]) {
    if (typeof c === "string" && c.trim()) return shortenText(c, 160);
  }
  return shortenText(characterDescription(p));
}

/** Экранирование для вставки пользовательского текста в HTML-строку. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
