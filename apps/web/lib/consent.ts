/**
 * @file lib/consent.ts
 * @description Выбор пользователя по cookie и похожим технологиям (Cookie Notice, раздел 3).
 *
 * Хранится в localStorage (строго необходимая запись о согласии) с версией: при смене
 * опциональных целей/получателей повышаем CONSENT_VERSION — баннер спросит заново.
 * Опциональные технологии (сейчас только аналитика PostHog) не включаются, пока нет
 * явного согласия. Изменения рассылаются событием CONSENT_EVENT.
 */

export const CONSENT_VERSION = "2026-12-17";
const STORAGE_KEY = "vf_cookie_consent";

export const CONSENT_EVENT = "vf-consent-change";
export const OPEN_SETTINGS_EVENT = "vf-open-cookie-settings";

export interface CookieConsent {
  version: string;
  /** Опциональная аналитика (PostHog: статистика использования и технические метрики). */
  analytics: boolean;
  /** ISO-время выбора. */
  decidedAt: string;
}

export function readConsent(): CookieConsent | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CookieConsent;
    if (parsed?.version !== CONSENT_VERSION) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function hasAnalyticsConsent(): boolean {
  return readConsent()?.analytics === true;
}

export function saveConsent(choice: { analytics: boolean }): CookieConsent {
  const consent: CookieConsent = {
    version: CONSENT_VERSION,
    analytics: choice.analytics,
    decidedAt: new Date().toISOString(),
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(consent));
  } catch {
    /* приватный режим: выбор действует до перезагрузки */
  }
  window.dispatchEvent(new CustomEvent<CookieConsent>(CONSENT_EVENT, { detail: consent }));
  return consent;
}

/** Открывает окно «Cookie Settings» (кнопка в футере, страница Cookie Notice). */
export function openCookieSettings() {
  window.dispatchEvent(new Event(OPEN_SETTINGS_EVENT));
}

/** Удаляет идентификаторы PostHog из cookie и localStorage при отзыве согласия. */
export function clearAnalyticsStorage() {
  try {
    for (const part of document.cookie.split(";")) {
      const name = part.split("=")[0]?.trim();
      if (name && name.startsWith("ph_")) {
        document.cookie = `${name}=; Max-Age=0; path=/`;
        document.cookie = `${name}=; Max-Age=0; path=/; domain=.${window.location.hostname.replace(/^www\./, "")}`;
      }
    }
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const key = window.localStorage.key(i);
      if (key && (key.startsWith("ph_") || key.startsWith("__ph"))) window.localStorage.removeItem(key);
    }
    for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
      const key = window.sessionStorage.key(i);
      if (key && (key.startsWith("ph_") || key.startsWith("__ph"))) window.sessionStorage.removeItem(key);
    }
  } catch {
    /* ignore */
  }
}

/**
 * Реестр технологий для окна «Cookie Settings» и страницы Cookie Notice.
 * Обновляйте при появлении новых cookie/хранилищ (инвентаризация по коду web).
 */
export interface CookieRegisterEntry {
  name: string;
  provider: string;
  type: string;
  purpose: string;
  duration: string;
  category: "Strictly necessary" | "Optional analytics";
}

export const COOKIE_REGISTER: CookieRegisterEntry[] = [
  { name: "accessToken, refreshToken", provider: "VirtFlirt", type: "Local storage", category: "Strictly necessary",
    purpose: "Keep you signed in and authenticate your requests", duration: "Until you log out or the session expires" },
  { name: "vf_cookie_consent", provider: "VirtFlirt", type: "Local storage", category: "Strictly necessary",
    purpose: "Remember your cookie choices and the version you accepted", duration: "Until you change or clear it" },
  { name: "vf_age_declaration", provider: "VirtFlirt", type: "Local storage", category: "Strictly necessary",
    purpose: "Remember your 18+ declaration so restricted content is not shown before it", duration: "Until you clear it" },
  { name: "contentMode", provider: "VirtFlirt", type: "Cookie", category: "Strictly necessary",
    purpose: "Apply the content mode you selected (adult or safe-for-work) to pages you request", duration: "1 year" },
  { name: "lang", provider: "VirtFlirt", type: "Local storage", category: "Strictly necessary",
    purpose: "Show the interface language you selected", duration: "Until you change or clear it" },
  { name: "chat-read-*", provider: "VirtFlirt", type: "Local storage", category: "Strictly necessary",
    purpose: "Mark which chat messages you have already read", duration: "Until you clear it" },
  { name: "Service worker cache", provider: "VirtFlirt", type: "Cache storage", category: "Strictly necessary",
    purpose: "Deliver the web app and notifications you enable", duration: "Until updated or cleared" },
  { name: "Turnstile", provider: "Cloudflare", type: "Security check", category: "Strictly necessary",
    purpose: "Protect sign-in and registration forms against automated abuse", duration: "Session" },
  { name: "ph_<project>_posthog, ph_* storage", provider: "PostHog (EU)", type: "Cookie and local storage", category: "Optional analytics",
    purpose: "Usage statistics and technical metrics (page visits, feature-use events). No session replay; no message or media content", duration: "Up to 1 year" },
];
