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

/** Экранирование для вставки пользовательского текста в HTML-строку. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
