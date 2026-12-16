/**
 * Куда вернуть пользователя после входа/регистрации.
 *
 * Страница, требующая входа (например /chat?characterId=… по ссылке из игры),
 * запоминает свой адрес перед переходом на /login. Логин, регистрация и
 * подтверждение почты после успеха отправляют туда, а не на главную.
 * Хранится в localStorage: переживает переход login → register и открытие
 * ссылки подтверждения из письма в том же браузере. Живёт сутки.
 */

const KEY = "returnTo";
const TTL_MS = 24 * 60 * 60 * 1000;

/** Только внутренние пути сайта: "/…", но не "//host" и не страницы входа. */
function isSafe(path: unknown): path is string {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return false;
  return !/^\/(login|register|verify-email|forgot-password|reset-password)(\/|\?|$)/.test(path);
}

/** Запомнить адрес (по умолчанию — текущий) перед отправкой на вход. */
export function rememberReturnTo(path?: string): void {
  if (typeof window === "undefined") return;
  const target = path ?? window.location.pathname + window.location.search;
  if (!isSafe(target)) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ path: target, at: Date.now() }));
  } catch {
    /* приватный режим и т.п. — просто вернём на главную */
  }
}

/** Адрес для возврата (или "/"). consume=true — забыть его после чтения. */
export function returnToPath(consume = true): string {
  if (typeof window === "undefined") return "/";
  try {
    const raw = localStorage.getItem(KEY);
    if (consume) localStorage.removeItem(KEY);
    if (!raw) return "/";
    const { path, at } = JSON.parse(raw) as { path?: unknown; at?: number };
    if (!isSafe(path) || typeof at !== "number" || Date.now() - at > TTL_MS) return "/";
    return path;
  } catch {
    return "/";
  }
}
