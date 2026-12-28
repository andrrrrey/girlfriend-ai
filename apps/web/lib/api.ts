/**
 * @file apps/web/lib/api.ts
 * @description Клиентская библиотека для взаимодействия с REST API бэкенда.
 *
 * Архитектура:
 * - Все запросы идут через apiFetch — универсальную обёртку с автоматической инъекцией JWT
 * - Токены хранятся в localStorage (accessToken + refreshToken)
 * - Реализован прозрачный Refresh Token Rotation: при 401 автоматически обновляет токен и повторяет запрос
 * - SSE-потоки (streamMessage, streamEditMessage, streamRegenerate, streamVoiceMessage) возвращают AbortController
 *   для отмены запроса (например, при закрытии чата)
 *
 * Экспортируемые группы:
 * - `auth` — регистрация, вход, выход, проверка авторизации
 * - `users` — профиль, пароль, социальные ссылки
 * - `admin` — управление настройками, персонажами, пользователями
 * - `chats` — CRUD чатов и сообщений
 * - `characters` — список публичных персонажей
 * - Функции SSE: streamMessage, streamEditMessage, streamRegenerate, streamVoiceMessage, fetchTTS
 *
 * Конфигурация:
 * - API_BASE: NEXT_PUBLIC_API_URL из env (по умолчанию http://localhost:8080)
 */

import type { Lang } from "./i18n";

const API_BASE = "/api-proxy";

/** Опции ресайза картинки на лету (см. GET /media/stream на бэкенде). */
export interface ImageResizeOpts {
  /** Целевая ширина. Допустимы: 96, 256, 400, 768, 1080. Иное игнорируется. */
  w?: number;
  /** Качество webp 40..90 (по умолчанию 80 на сервере). */
  q?: number;
}

/**
 * Превращает S3-ключ в URL медиа-стрима (с долгим immutable-кешем).
 * Используется на админских страницах, где сервер возвращает ключи, но не URL.
 * Если переданы opts.w/opts.q — сервер вернёт сжатый webp нужной ширины.
 */
export function streamUrlForKey(
  key: string | null | undefined,
  opts?: ImageResizeOpts,
): string | null {
  if (!key) return null;
  const params = new URLSearchParams({ key });
  if (opts?.w) params.set("w", String(opts.w));
  if (opts?.q) params.set("q", String(opts.q));
  return `${API_BASE}/media/stream?${params.toString()}`;
}

/**
 * Дописывает параметры ресайза к уже готовому URL медиа-стрима
 * (например, к avatarUrl, который сервер отдаёт как /media/stream?key=...).
 * Параметры добавляются только для наших стрим-URL; чужие URL не трогаем.
 */
export function resizedMediaUrl(
  url: string | null | undefined,
  opts: ImageResizeOpts,
): string | null {
  if (!url) return null;
  if (!url.includes("/media/stream")) return url;
  if (!opts.w && !opts.q) return url;
  const sep = url.includes("?") ? "&" : "?";
  const extra: string[] = [];
  if (opts.w && !/[?&]w=/.test(url)) extra.push(`w=${opts.w}`);
  if (opts.q && !/[?&]q=/.test(url)) extra.push(`q=${opts.q}`);
  return extra.length ? `${url}${sep}${extra.join("&")}` : url;
}

/**
 * Соотношения сторон, которые понимает генерация (h/w). undefined = дефолт модели
 * (портрет 2:3: SDXL 1024×1536, Flux/ZImage 832×1216, Grok 2:3).
 */
const GEN_ASPECTS: Array<{ value: string | undefined; ratio: number }> = [
  { value: "9:16", ratio: 16 / 9 },
  { value: undefined, ratio: 3 / 2 },
  { value: "4:5", ratio: 5 / 4 },
  { value: "1:1", ratio: 1 },
  { value: "5:4", ratio: 4 / 5 },
  { value: "16:9", ratio: 9 / 16 },
];

/**
 * aspectRatio для img2img по фото персонажа: ближайший поддерживаемый к пропорции
 * самого аватара. Кадр другой пропорции img2img растягивает/кадрирует исходник —
 * лицо и фигура искажаются. Грузим 256px-дериватив: пропорции те же, а в UI он
 * обычно уже в кеше. Не удалось загрузить → undefined (дефолт модели, 2:3).
 */
export function aspectRatioForImage(url: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      if (!img.naturalWidth) return resolve(undefined);
      const ratio = img.naturalHeight / img.naturalWidth;
      let best = GEN_ASPECTS[1];
      for (const a of GEN_ASPECTS) {
        if (Math.abs(a.ratio - ratio) < Math.abs(best.ratio - ratio)) best = a;
      }
      resolve(best.value);
    };
    img.onerror = () => resolve(undefined);
    img.src = resizedMediaUrl(url, { w: 256 }) ?? url;
  });
}

/**
 * srcset из нескольких ширин медиа-стрима — браузер сам выберет нужную под
 * DPR/размер (на ретине карточке 250px нужен ~500px, а не 400px).
 * Для чужих URL (не наш стрим) возвращает undefined — srcset не нужен.
 */
export function resizedMediaSrcSet(
  url: string | null | undefined,
  widths: number[],
  q?: number,
): string | undefined {
  if (!url || !url.includes("/media/stream")) return undefined;
  return widths
    .map((w) => `${resizedMediaUrl(url, { w, q })} ${w}w`)
    .join(", ");
}

/**
 * Пара JWT-токенов, возвращаемая при входе/регистрации/обновлении.
 * accessToken — короткоживущий JWT (7 дней).
 * refreshToken — долгоживущий UUID (30 дней), хранится в БД.
 */
interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

/**
 * Читает токены из localStorage.
 * Возвращает null на сервере (SSR) или если токены не найдены.
 *
 * @returns {TokenPair | null} Токены или null
 */
function getTokens(): TokenPair | null {
  if (typeof window === "undefined") return null; // SSR guard
  const accessToken = localStorage.getItem("accessToken");
  const refreshToken = localStorage.getItem("refreshToken");
  if (!accessToken || !refreshToken) return null;
  return { accessToken, refreshToken };
}

/**
 * ID пользователя, которому принадлежит текущий accessToken (поле sub в JWT).
 * Токен общий для всех вкладок, поэтому аккаунт мог смениться в другой вкладке.
 * Подпись не проверяется — только для сверки на клиенте.
 */
export function getTokenUserId(): string | null {
  const payload = getTokens()?.accessToken.split(".")[1];
  if (!payload) return null;
  try {
    const { sub } = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: unknown };
    return typeof sub === "string" ? sub : null;
  } catch {
    return null;
  }
}

/**
 * Сохраняет оба токена в localStorage.
 * Вызывается после login, register и successful token refresh.
 *
 * @param {TokenPair} tokens - Новая пара токенов
 */
function saveTokens(tokens: TokenPair) {
  localStorage.setItem("accessToken", tokens.accessToken);
  localStorage.setItem("refreshToken", tokens.refreshToken);
}

/**
 * Удаляет оба токена из localStorage.
 * Вызывается при logout и при неудачном обновлении токена.
 */
function clearTokens() {
  localStorage.removeItem("accessToken");
  localStorage.removeItem("refreshToken");
}

/**
 * Промис текущего обновления токена (single-flight).
 *
 * Refresh Token Rotation на сервере одноразовый: каждый /auth/refresh
 * инвалидирует старый refreshToken. Если несколько запросов одновременно
 * получают 401 (например, /users/me из auth-контекста и /admin/blog-posts
 * при загрузке страницы), они не должны дёргать /auth/refresh каждый со своим
 * (уже одним и тем же) токеном: первый ротирует его, остальные получают 401 и
 * вызывают clearTokens() → пользователя разлогинивает. Поэтому все параллельные
 * обновления делят один и тот же запрос.
 */
let refreshInFlight: Promise<string | null> | null = null;

/**
 * Пытается обновить accessToken через POST /auth/refresh.
 *
 * Реализует Refresh Token Rotation — сервер возвращает новую пару токенов.
 * Single-flight: параллельные вызовы возвращают один и тот же промис, чтобы
 * одноразовый refreshToken не тратился дважды.
 * При любой ошибке (сеть, 401, истёкший refresh) — очищает токены.
 *
 * @returns {Promise<string | null>} Новый accessToken или null при неудаче
 */
function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = doRefreshAccessToken().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

/**
 * Access-токен для соединений в обход apiFetch (WebSocket эфира).
 * refresh=true — прежний токен сервер уже отверг, получить новый.
 */
export async function getAccessToken(refresh = false): Promise<string | null> {
  return refresh ? refreshAccessToken() : (getTokens()?.accessToken ?? null);
}

/** Собственно один сетевой запрос обновления токена. См. refreshAccessToken. */
async function doRefreshAccessToken(): Promise<string | null> {
  const tokens = getTokens();
  if (!tokens?.refreshToken) return null;

  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: tokens.refreshToken }),
    });

    if (!res.ok) {
      clearTokens();
      return null;
    }

    const data: TokenPair = await res.json();
    saveTokens(data);
    return data.accessToken;
  } catch {
    clearTokens();
    return null;
  }
}

/**
 * Универсальная обёртка для HTTP-запросов к API.
 *
 * Особенности:
 * - Автоматически добавляет заголовок Authorization: Bearer <accessToken>
 * - При HTTP 401 автоматически пробует обновить токен и повторяет запрос (один раз)
 * - HTTP 204 (No Content) возвращает undefined без попытки парсить JSON
 * - При ошибках бросает ApiError с HTTP-статусом и сообщением
 *
 * @template T - Тип возвращаемого значения
 * @param {string} path - Путь запроса (например, "/users/me")
 * @param {RequestInit} [options] - Стандартные fetch options (method, body, headers)
 * @returns {Promise<T>} Распарсенный JSON-ответ
 * @throws {ApiError} При любом non-ok HTTP статусе
 */
export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const tokens = getTokens();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };

  if (tokens?.accessToken) {
    headers["Authorization"] = `Bearer ${tokens.accessToken}`;
  }

  let res = await fetch(`${API_BASE}${path}`, { ...options, headers });

  // If 429, do NOT attempt refresh — just throw immediately
  if (res.status === 429) {
    throw new ApiError(429, "Too Many Requests — please wait a moment and try again");
  }

  // If 401, try refreshing the token once — transparent token rotation
  if (res.status === 401 && tokens?.refreshToken) {
    const newAccessToken = await refreshAccessToken();
    if (newAccessToken) {
      headers["Authorization"] = `Bearer ${newAccessToken}`;
      res = await fetch(`${API_BASE}${path}`, { ...options, headers });
    }
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.message || res.statusText, body);
  }

  if (res.status === 204) return undefined as T; // No Content — нет тела ответа
  return res.json();
}

/**
 * Ошибка API-запроса с HTTP-статусом.
 * Используется в catch-блоках для определения типа ошибки (403, 429, etc.).
 */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: any,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

// ─── Auth API ─────────────────────────────────────────────────

/**
 * Методы авторизации.
 * Все методы, возвращающие токены, автоматически сохраняют их в localStorage.
 */
/** Текущий язык интерфейса (как его выбирает LanguageProvider) — для писем при регистрации. */
function currentUiLang(): string | undefined {
  const ok = (v: unknown): v is string => v === "en" || v === "ru" || v === "de" || v === "fr";
  try {
    const stored = localStorage.getItem("lang");
    if (ok(stored)) return stored;
    const browser = navigator.language?.slice(0, 2).toLowerCase();
    return ok(browser) ? browser : undefined;
  } catch {
    return undefined;
  }
}

export const auth = {
  /**
   * Регистрирует нового пользователя и сохраняет токены.
   * @param {string} email - Email нового пользователя
   * @param {string} password - Пароль (минимум 6 символов)
   * @returns {Promise<TokenPair>} Пара токенов доступа
   */
  async register(
    email: string,
    password: string,
    turnstileToken?: string,
    isAdult?: boolean,
    marketingOptIn?: boolean,
  ): Promise<{ message: string }> {
    // acceptTerms: форма не отправляется без отмеченной галочки Terms of Service.
    return apiFetch<{ message: string }>("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email, password, turnstileToken, isAdult, lang: currentUiLang(), acceptTerms: true, marketingOptIn: !!marketingOptIn,
      }),
    });
  },

  /**
   * Выполняет вход и сохраняет токены.
   * @param {string} email - Email пользователя
   * @param {string} password - Пароль
   * @returns {Promise<TokenPair>} Пара токенов доступа
   */
  async login(email: string, password: string, turnstileToken?: string): Promise<TokenPair> {
    const data = await apiFetch<TokenPair>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password, turnstileToken }),
    });
    saveTokens(data);
    return data;
  },

  /**
   * Выполняет выход: инвалидирует refresh token на сервере и очищает localStorage.
   * Ошибки сети при logout игнорируются — токены всё равно очищаются локально.
   */
  async logout(): Promise<void> {
    const tokens = getTokens();
    if (tokens?.refreshToken) {
      await apiFetch("/auth/logout", {
        method: "POST",
        body: JSON.stringify({ refreshToken: tokens.refreshToken }),
      }).catch(() => {}); // Игнорируем ошибки при logout
    }
    clearTokens();
  },

  /**
   * Проверяет наличие accessToken в localStorage (клиентская проверка).
   * Не проверяет валидность токена на сервере — используется для быстрого UI-решения.
   * @returns {boolean} true, если accessToken присутствует
   */
  isAuthenticated(): boolean {
    return !!getTokens()?.accessToken;
  },

  async forgotPassword(email: string): Promise<{ message: string }> {
    return apiFetch<{ message: string }>("/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
  },

  async resetPassword(token: string, newPassword: string): Promise<{ message: string }> {
    return apiFetch<{ message: string }>("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({ token, newPassword }),
    });
  },

  async resendVerification(email: string): Promise<{ message: string }> {
    return apiFetch<{ message: string }>("/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
  },
};

/**
 * Текущий режим контента из localStorage ("nsfw" | "sfw"). Единый источник для
 * клиентских запросов фидов и генерации, чтобы не прокидывать режим через все
 * вызовы. По умолчанию "nsfw" (в т.ч. на сервере, где localStorage недоступен).
 */
export function getClientContentMode(): "nsfw" | "sfw" {
  if (typeof window === "undefined") return "nsfw";
  try {
    return localStorage.getItem("contentMode") === "sfw" ? "sfw" : "nsfw";
  } catch {
    return "nsfw";
  }
}

// ─── Users API ────────────────────────────────────────────────

/**
 * Профиль пользователя (возвращается GET /users/me).
 */
export interface UserProfile {
  id: string;
  email: string;
  nickname: string | null;
  avatarUrl: string | null;
  aboutMe: string | null;
  role: string;           // "user" | "moderator" | "admin"
  subscription: string;  // "free" | "premium" | ...
  lang: string;          // "en" | "ru" | "de" | "fr"
  contentMode: string;   // "nsfw" | "sfw"
  isAdult: boolean;      // подтверждение 18+ при регистрации
  /** Часовой пояс IANA (тихие часы инициативных сообщений). */
  timezone?: string | null;
  /** Предпочтения (профиль → Preferences): фильтры по умолчанию на главной и в галерее. */
  preferences?: import("./preferences").UserPreferences;
  createdAt: string;     // ISO 8601
  socialLinks: { provider: string; url: string }[];
}

export interface PublicUserProfile {
  id: string;
  nickname: string | null;
  avatarUrl: string | null;
  aboutMe: string | null;
  socialLinks: { provider: string; url: string }[];
  followerCount: number;
  likeCount: number;
  characterCount: number;
  isFollowing: boolean;
  createdAt: string;
}

/**
 * Методы управления профилем пользователя.
 */
export const users = {
  /** Возвращает профиль текущего пользователя (GET /users/me). */
  async getProfile(): Promise<UserProfile> {
    return apiFetch<UserProfile>("/users/me");
  },

  /**
   * Обновляет профиль (PATCH /users/me). Все поля опциональны.
   * @param data - Поля для обновления: nickname, avatarUrl, lang, aboutMe
   */
  async updateProfile(
    data: Partial<Pick<UserProfile, "nickname" | "avatarUrl" | "lang" | "aboutMe" | "contentMode" | "preferences">> & { timezone?: string },
  ): Promise<UserProfile> {
    return apiFetch<UserProfile>("/users/me", {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  /** Checks if a nickname is available (GET /users/check-nickname). */
  async checkNickname(nickname: string): Promise<{ available: boolean }> {
    return apiFetch<{ available: boolean }>(`/users/check-nickname?nickname=${encodeURIComponent(nickname)}`);
  },

  /** Returns a public user profile by nickname (GET /users/:nickname). */
  async getPublicProfile(nickname: string): Promise<PublicUserProfile> {
    return apiFetch<PublicUserProfile>(`/users/${encodeURIComponent(nickname)}`);
  },

  /** Follows a user (POST /users/:nickname/follow). */
  async follow(nickname: string): Promise<{ following: boolean }> {
    return apiFetch<{ following: boolean }>(`/users/${encodeURIComponent(nickname)}/follow`, { method: "POST" });
  },

  /** Unfollows a user (DELETE /users/:nickname/follow). */
  async unfollow(nickname: string): Promise<{ following: boolean }> {
    return apiFetch<{ following: boolean }>(`/users/${encodeURIComponent(nickname)}/follow`, { method: "DELETE" });
  },

  /** Returns whether the current user follows the given user. */
  async getFollowStatus(nickname: string): Promise<{ following: boolean }> {
    return apiFetch<{ following: boolean }>(`/users/${encodeURIComponent(nickname)}/follow-status`);
  },

  /**
   * Изменяет пароль (PATCH /users/me/password).
   * Требует текущий пароль для подтверждения — защита от CSRF.
   */
  async changePassword(
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    return apiFetch("/users/me/password", {
      method: "PATCH",
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  /**
   * Создаёт или обновляет социальную ссылку (PUT /users/me/social-links).
   * Уникальность по паре (userId, provider).
   * @param {string} provider - Провайдер: "vk" | "instagram" | "x"
   * @param {string} url - URL профиля
   */
  async upsertSocialLink(
    provider: string,
    url: string,
  ): Promise<{ provider: string; url: string }> {
    return apiFetch("/users/me/social-links", {
      method: "PUT",
      body: JSON.stringify({ provider, url }),
    });
  },

  /**
   * Удаляет социальную ссылку (DELETE /users/me/social-links/:provider).
   * Идемпотентна — не ошибается если ссылки нет.
   * @param {string} provider - Провайдер соцсети
   */
  async deleteSocialLink(provider: string): Promise<void> {
    return apiFetch(`/users/me/social-links/${provider}`, {
      method: "DELETE",
    });
  },
};

// ─── Character Options ───────────────────────────────────────

/** Картинки варианта под стиль генерации (ключ — generation_style, например "realism"). */
export type OptionImageVariantUrls = Record<string, { thumbUrl: string | null; fullUrl: string | null }>;

export interface CharacterOption {
  /** Код варианта из пака картинок (например, "large_br"). */
  code?: string | null;
  /** Подписи {en,ru,de,fr} из пака картинок. */
  labels?: Partial<Record<"en" | "ru" | "de" | "fr", string>> | null;
  /** false — вариант скрыт на сайте (виден только в админке). */
  active?: boolean;
  /** Синонимы (ru/en) — как пользователь может назвать опцию в сообщении. */
  synonyms?: string[];
  id: string;
  category: string;
  name: string;
  prompt?: string | null;
  imageUrl?: string | null;
  imageThumbKey?: string | null;
  imageFullKey?: string | null;
  imageThumbUrl?: string | null;
  imageFullUrl?: string | null;
  // Картинки под стиль генерации: {"realism": {thumbUrl, fullUrl}}
  imageVariantUrls?: OptionImageVariantUrls | null;
  order: number;
  generationStyle?: string | null;
  nsfw: boolean;
  createdAt: string;
}

/** Суффикс ?mode=sfw для скрытия NSFW-опций в SFW-режиме (в NSFW показываем все). */
function optionModeQuery(): string {
  return getClientContentMode() === "sfw" ? "?mode=sfw" : "";
}

export async function getCharacterOptions(): Promise<CharacterOption[]> {
  return apiFetch<CharacterOption[]>(`/generation/character-options${optionModeQuery()}`);
}

// ─── Voices (каталог голосов ElevenLabs) ─────────────────────

export interface Voice {
  id: string;
  name: string;      // отображаемое имя (в Шаге 2 создания персонажа)
  voiceId: string;   // ElevenLabs voice id, используется при TTS
  order: number;
  isActive: boolean;
  code: string | null;                       // velvet, honey… — по нему названы файлы образцов
  description: Partial<Record<Lang, string>>; // описание по языкам сайта
  tags: string[];
  samples: Partial<Record<Lang, string>>;     // URL образцов голоса по языкам сайта
  createdAt: string;
  updatedAt: string;
}

/** Поля голоса, которые админка создаёт и меняет. */
export interface VoiceInput {
  name: string;
  voiceId: string;
  order?: number;
  isActive?: boolean;
  code?: string | null;
  description?: Partial<Record<Lang, string>>;
  tags?: string[];
  samples?: Partial<Record<Lang, string>>;
}

/** Активные голоса для флоу создания персонажа (GET /voices). */
export async function getVoices(): Promise<Voice[]> {
  return apiFetch<Voice[]>("/voices");
}

/** Статус фоновой задачи автогенерации персонажей. */
export type AutogenStatus =
  | "running"
  | "paused"
  | "completed"
  | "cancelled"
  | "stopped_no_balance"
  | "failed";

/** Задача автогенерации персонажей (админка). */
export interface AutogenTask {
  id: string;
  status: AutogenStatus;
  total: number;
  succeeded: number;
  failed: number;
  lastError: string | null;
  characterIds: string[];
  /** Детали созданных персонажей для миниатюр (может отсутствовать у старых задач). */
  characters?: { id: string; name: string; avatarUrl: string | null }[];
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  /** Параметры запуска: режим контента и выбранные стили (id опций STYLE; пусто — все). */
  params?: { contentMode?: "nsfw" | "sfw"; styleIds?: string[] } | null;
}

/** Статус фоновой задачи автопереписки (совпадает с AutogenStatus). */
export type AutoChatStatus = AutogenStatus;

/** Одна находка QA-анализа автопереписки. */
export interface AutoChatFinding {
  category: string;
  severity: "low" | "medium" | "high";
  quote: string;
  explanation: string;
  suggestion: string;
}

/** Сохранённый результат анализа (по персонажу или сводный). */
export interface AutoChatAnalysis {
  id: string;
  taskId: string | null;
  characterId: string | null;
  scope: "character" | "summary";
  summary: string;
  findings: AutoChatFinding[];
  messagesAnalyzed: number;
  createdAt: string;
}

/** Задача автопереписки робота с персонажами (админка, QA). */
export interface AutoChatTask {
  id: string;
  status: AutoChatStatus;
  characterIds: string[];
  turnsPerChar: number;
  total: number;
  succeeded: number;
  failed: number;
  sessionIds: string[];
  lastError: string | null;
  /** Цели с привязкой к созданной сессии (для ссылок на чат). */
  characters?: { id: string; name: string; avatarUrl: string | null; sessionId: string | null }[];
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

/** Задача автогенерации контента для персонажей (админка, «Вовлечённость»). */
/** Фоновая задача автокомментариев (хранится в памяти API). */
export interface CommentGenJob {
  id: string;
  status: "running" | "done" | "failed";
  targets: number;
  targetsDone: number;
  requested: number;
  created: number;
  errors: string[];
  startedAt: string;
  finishedAt?: string;
}

export interface EngagementGenTask {
  id: string;
  status: AutogenStatus;
  total: number;
  succeeded: number;
  failed: number;
  imagesPerChar: number;
  videosPerChar: number;
  characterIds: string[];
  /** id созданных image/video AiJob (попадают в галерею/шортсы). */
  mediaJobIds: string[];
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

// ─── Gen Test (тестовый перебор генераций, админка) ──────────

export type GenTestStatus = "running" | "completed" | "cancelled" | "failed";

export interface GenTestTask {
  id: string;
  characterId: string;
  status: GenTestStatus;
  mode: "img2img" | "txt2img";
  total: number;
  done: number;
  failed: number;
  concurrency: number;
  seed: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface GenTestItem {
  id: string;
  order: number;
  label: string;
  status: "pending" | "processing" | "completed" | "failed";
  prompt: string;
  jobId: string | null;
  imageUrl: string | null;
  error: string | null;
}

// ─── Appearance Options ──────────────────────────────────────

export interface AppearanceOption {
  /** Код варианта из пака картинок (например, "large_br"). */
  code?: string | null;
  /** Подписи {en,ru,de,fr} из пака картинок. */
  labels?: Partial<Record<"en" | "ru" | "de" | "fr", string>> | null;
  /** false — вариант скрыт на сайте (виден только в админке). */
  active?: boolean;
  /** Синонимы (ru/en) — как пользователь может назвать опцию в сообщении. */
  synonyms?: string[];
  id: string;
  categoryId: string;
  name: string;
  prompt?: string | null;
  imageUrl?: string | null;
  imageThumbKey?: string | null;
  imageFullKey?: string | null;
  imageThumbUrl?: string | null;
  imageFullUrl?: string | null;
  // Картинки под стиль генерации: {"realism": {thumbUrl, fullUrl}}
  imageVariantUrls?: OptionImageVariantUrls | null;
  order: number;
  nsfw: boolean;
  createdAt: string;
}

export interface AppearanceCategory {
  /** Подписи группы {en,ru,de,fr} из пака картинок. */
  labels?: Partial<Record<"en" | "ru" | "de" | "fr", string>> | null;
  id: string;
  tab: string;
  name: string;
  order: number;
  createdAt: string;
  options: AppearanceOption[];
}

export interface AppearanceOptionsResponse {
  OUTFITS: AppearanceCategory[];
  OUTFIT_DETAILS: AppearanceCategory[];
}

export async function getAppearanceOptions(): Promise<AppearanceOptionsResponse> {
  return apiFetch<AppearanceOptionsResponse>(`/generation/appearance-options${optionModeQuery()}`);
}

// ─── Pose Options ────────────────────────────────────────────

export interface PoseOption {
  /** Код варианта из пака картинок (например, "large_br"). */
  code?: string | null;
  /** Подписи {en,ru,de,fr} из пака картинок. */
  labels?: Partial<Record<"en" | "ru" | "de" | "fr", string>> | null;
  /** false — вариант скрыт на сайте (виден только в админке). */
  active?: boolean;
  /** Синонимы (ru/en) — как пользователь может назвать опцию в сообщении. */
  synonyms?: string[];
  id: string;
  categoryId: string;
  name: string;
  prompt?: string | null;
  imageUrl?: string | null;
  imageThumbKey?: string | null;
  imageFullKey?: string | null;
  imageThumbUrl?: string | null;
  imageFullUrl?: string | null;
  // Картинки под стиль генерации: {"realism": {thumbUrl, fullUrl}}
  imageVariantUrls?: OptionImageVariantUrls | null;
  order: number;
  nsfw: boolean;
  createdAt: string;
}

export interface PoseCategory {
  /** Подписи группы {en,ru,de,fr} из пака картинок. */
  labels?: Partial<Record<"en" | "ru" | "de" | "fr", string>> | null;
  id: string;
  tab: string;
  name: string;
  order: number;
  createdAt: string;
  options: PoseOption[];
}

export interface PoseOptionsResponse {
  FACIAL_EXPRESSION: PoseCategory[];
  POSE: PoseCategory[];
}

export async function getPoseOptions(): Promise<PoseOptionsResponse> {
  return apiFetch<PoseOptionsResponse>(`/generation/pose-options${optionModeQuery()}`);
}

// ─── Scene Options ────────────────────────────────────────────

export interface SceneOption {
  /** Код варианта из пака картинок (например, "large_br"). */
  code?: string | null;
  /** Подписи {en,ru,de,fr} из пака картинок. */
  labels?: Partial<Record<"en" | "ru" | "de" | "fr", string>> | null;
  /** false — вариант скрыт на сайте (виден только в админке). */
  active?: boolean;
  /** Синонимы (ru/en) — как пользователь может назвать опцию в сообщении. */
  synonyms?: string[];
  id: string;
  categoryId: string;
  name: string;
  prompt?: string | null;
  imageUrl?: string | null;
  imageThumbKey?: string | null;
  imageFullKey?: string | null;
  imageThumbUrl?: string | null;
  imageFullUrl?: string | null;
  // Картинки под стиль генерации: {"realism": {thumbUrl, fullUrl}}
  imageVariantUrls?: OptionImageVariantUrls | null;
  order: number;
  nsfw: boolean;
  createdAt: string;
}

export interface SceneCategory {
  /** Подписи группы {en,ru,de,fr} из пака картинок. */
  labels?: Partial<Record<"en" | "ru" | "de" | "fr", string>> | null;
  id: string;
  tab: string;
  name: string;
  order: number;
  createdAt: string;
  options: SceneOption[];
}

export interface SceneOptionsResponse {
  LOCATION: SceneCategory[];
}

export async function getSceneOptions(): Promise<SceneOptionsResponse> {
  return apiFetch<SceneOptionsResponse>(`/generation/scene-options${optionModeQuery()}`);
}

// ─── Camera Options ───────────────────────────────────────────

export interface CameraOption {
  /** Код варианта из пака картинок (например, "large_br"). */
  code?: string | null;
  /** Подписи {en,ru,de,fr} из пака картинок. */
  labels?: Partial<Record<"en" | "ru" | "de" | "fr", string>> | null;
  /** false — вариант скрыт на сайте (виден только в админке). */
  active?: boolean;
  /** Синонимы (ru/en) — как пользователь может назвать опцию в сообщении. */
  synonyms?: string[];
  id: string;
  section: string;
  name: string;
  prompt?: string | null;
  imageUrl?: string | null;
  imageThumbKey?: string | null;
  imageFullKey?: string | null;
  imageThumbUrl?: string | null;
  imageFullUrl?: string | null;
  // Картинки под стиль генерации: {"realism": {thumbUrl, fullUrl}}
  imageVariantUrls?: OptionImageVariantUrls | null;
  order: number;
  nsfw: boolean;
  createdAt: string;
}

export interface CameraOptionsResponse {
  FRAMING: CameraOption[];
  CAMERA_ANGLE: CameraOption[];
}

export async function getCameraOptions(): Promise<CameraOptionsResponse> {
  return apiFetch<CameraOptionsResponse>(`/generation/camera-options${optionModeQuery()}`);
}

// ─── Admin API ───────────────────────────────────────────────

/** Одна созданная генерация в отчёте расходов. */
export interface GenerationCostItem {
  jobId: string;
  type: string;      // "image" | "video" | "tts" | "stt" | "chat"
  model: string;
  prompt: string;
  units?: number | null; // символы (tts) / секунды аудио (stt) / токены (chat); null для image/video
  promptTokens?: number | null;     // чат: входные токены
  completionTokens?: number | null; // чат: выходные токены
  providerCostUsd?: number | null;  // фактическая стоимость у провайдера (OpenRouter)
  createdAt: string; // ISO 8601
}

/** Агрегат количества генераций по (тип, модель) для подсчёта итогов. */
export interface GenerationCostBreakdown {
  type: string;
  model: string;
  count: number;
  units?: number; // суммарные единицы тарификации (символы/секунды); 0 для image/video
  providerCost?: number;        // сумма фактической стоимости от провайдера
  estCount?: number;            // записей без фактической стоимости (оцениваются по ценам)
  estUnits?: number;            // их единицы без разбивки на вход/выход
  estPromptTokens?: number;     // их входные токены (чат)
  estCompletionTokens?: number; // их выходные токены (чат)
}

// ─── Финансовая модель (GET/POST /admin/finance-model) ─────────────────────

export type FinanceOperationKey =
  | "chat_message"
  | "chat_greeting"
  | "stt_message"
  | "tts_per_1k_chars"
  | "image"
  | "image_hires_extra"
  | "video";

/** Профиль потребления пользователя за месяц. */
export interface FinanceUsageMix {
  chatMessages: number;
  images: number;
  hiresImages: number;
  videos: number;
  ttsChars: number;
  sttMessages: number;
}

/** Допущения финансовой модели. */
export interface FinanceAssumptions {
  targetMargin: number;
  paymentFeePct: number;
  paymentFixedUsd: number;
  refundPct: number;
  creditPriceUsd: number;
  usage: FinanceUsageMix;
  costOverrides?: Partial<Record<FinanceOperationKey, number>>;
  gridPrices?: number[];
  premiumPrices?: number[];
}

export interface FinanceOperation {
  key: FinanceOperationKey;
  label: string;
  unit: string;
  costUsd: number;
  samples: number;
  basis: string;
  currentCredits: number;
  currentMargin: number | null;
  recommendedCredits: number;
  recommendedMargin: number | null;
  note?: string;
}

export interface FinanceModelRow {
  type: "image" | "video";
  model: string;
  costUsd: number;
  samples: number;
  currentCredits: number;
  currentMargin: number | null;
  recommendedCredits: number;
  recommendedMargin: number | null;
}

export interface FinanceMix {
  credits: number;
  costUsd: number;
  costPerCredit: number;
  spendUsd: number;
  margin: number | null;
}

export interface FinanceProduct {
  id: string;
  kind: string;
  title: string;
  priceUsd: number;
  credits: number;
  periodDays: number | null;
  active: boolean;
  usdPerCredit: number | null;
  netUsd: number;
  aiCostUsd: number;
  margin: number | null;
  marginRecommended: number | null;
  maxCreditsAtTarget: number;
  status: "ok" | "low" | "loss";
}

export interface FinanceGridItem {
  kind: "credits" | "premium";
  title: string;
  priceUsd: number;
  credits: number;
  bonusPct: number;
  periodDays: number | null;
  usdPerCredit: number;
  margin: number | null;
}

export interface FinanceResult {
  assumptions: FinanceAssumptions;
  netShare: number;
  netCreditValueUsd: number;
  operations: FinanceOperation[];
  models: FinanceModelRow[];
  recommendedPrices: PriceItems;
  mix: { current: FinanceMix; recommended: FinanceMix };
  products: FinanceProduct[];
  grid: FinanceGridItem[];
  welcomeBonus: { credits: number; costUsd: number };
  warnings: string[];
}

export interface FinanceData {
  windowDays: number;
  usage: {
    activeUsers: number;
    payingUsers: number;
    perActiveUser: FinanceUsageMix;
    perPayingUser: FinanceUsageMix;
  };
  prices: PriceItems;
  priceVersion: number;
  welcomeBonus: number;
}

/** Источник цены модели. */
export type ModelPriceSource =
  | "manual"
  | "default"
  | "openrouter"
  | "atlascloud"
  | "modelslab"
  | "elevenlabs"
  | "openai"
  | "civitai"
  | "history";

/** Себестоимость модели (GET /admin/model-pricing). */
export interface ModelPrice {
  model: string;
  type: string;                 // "image" | "video" | "tts" | "stt" | "chat"
  price: number | null;         // основная цена (для чата — вход за 1M токенов)
  outputPrice: number | null;   // чат: выход за 1M токенов
  meta: {
    source: ModelPriceSource;
    updatedAt?: string;
    checkedAt?: string;
    locked?: boolean;
    note?: string;
    lastError?: string;
  };
}

/** Результат автообновления цен (POST /admin/model-pricing/refresh). */
export interface ModelPricingRefreshResult {
  errors: string[];
  summary: { updated: number; unchanged: number; locked: number; notFound: number };
  models: ModelPrice[];
}

/** Данные раздела «Расходы» (GET /admin/generation-costs). */
export interface GenerationCosts {
  currency: string;
  rows: GenerationCostItem[];
  total: number;                              // всего генераций под фильтр (для пагинации)
  pricing: Record<string, number>;            // сохранённые цены за генерацию по моделям
  availableModels: { type: string; model: string }[];
  breakdown: GenerationCostBreakdown[];       // количества по моделям под фильтр
}

/** Настройка приложения (ключ-значение, хранится в БД). */
export interface AppSetting {
  key: string;
  value: string;
  updatedAt: string; // ISO 8601
}

/** Пользователь в admin-панели (расширенный профиль с usage-статистикой). */
export interface AdminUserStats {
  imageCount: number;
  videoCount: number;
  chatCount: number;
  characterCount: number;
}

export interface AdminUserDetailedStats extends AdminUserStats {
  modelsUsed: { model: string; count: number }[];
}

export interface AdminUser {
  id: string;
  email: string;
  nickname: string | null;
  avatarUrl: string | null;
  role: string;
  subscription: string;
  isDemo: boolean;
  lang: string;
  createdAt: string;
  usageCounters?: { action: string; count: number; resetAt: string }[];
  stats?: AdminUserStats;
}

/** Персонаж AI (используется и в admin-панели и в публичном каталоге). */
export interface Character {
  id: string;
  name: string;
  systemPrompt: string;                    // Системный промпт для LLM
  personality: Record<string, unknown>;    // JSON: age, traits, hobbies
  avatarUrl: string | null;
  /** До 3 картинок для листания на карточке (аватар + последние генерации); только в списке. */
  previewImages?: string[];
  voiceId: string | null;                  // ElevenLabs voice ID
  tags: string[];
  isPublic: boolean;                       // Виден ли в публичном каталоге
  createdAt: string;
  createdBy: string | null;
  creator?: {
    id: string;
    nickname: string | null;
    avatarUrl: string | null;
    followerCount?: number;
    likeCount?: number;
  } | null;
}

export interface StoryCharacter {
  id: string;
  name: string;
  avatarUrl: string | null;
  hasActiveStory: boolean;
  storyCount: number;
  latestStoryAt: string | null;
}

/** Запись блога (админ-панель). Тело `content` — HTML из редактора. */
export interface BlogCoverStatus {
  queued: number;
  /** Запись, обложка которой рисуется сейчас. */
  currentId: string | null;
  /** Записей без обложки. */
  missing: number;
  lastError: string | null;
}

export interface BlogPost {
  id: string;
  title: string;
  slug: string;
  content: string;
  excerpt: string | null;
  category: string;
  coverImageUrl: string | null;
  tags: string[];
  isPublished: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Жалоба на персонажа (admin-панель). */
export interface AdminReport {
  id: string;
  reasons: string[];
  details: string | null;
  status: string;
  createdAt: string;
  user: { id: string; email: string; nickname: string | null } | null;
  character: { id: string; name: string } | null;
  /** Полиморфная цель: character | short | image (фото галереи). */
  targetType?: string;
  targetId?: string | null;
  /** Медиа цели для short/image (подписанный url и автор). */
  target?: { type: string; url: string | null; author: { id: string; nickname: string | null } | null } | null;
  /** Публичная форма /legal/report: report | intimate_image (срочно, 48 ч). */
  kind?: string;
  contentUrl?: string | null;
  reporterName?: string | null;
  reporterEmail?: string | null;
  signature?: string | null;
}

export interface StoryImage {
  id: string;
  url: string;
  label: string;
  createdAt: string;
}

/**
 * Методы admin-панели.
 * Все запросы требуют роль "admin" (JWT + RolesGuard).
 */
/** Прогресс автогенерации синонимов опций генерации. */
export interface OptionSynonymsStatus {
  state: "idle" | "running" | "done" | "failed";
  total: number;
  processed: number;
  updated: number;
  failedBatches: number;
  overwrite: boolean;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

/** Прогресс описания аватаров персонажей моделью со зрением. */
export interface CharacterIdentityStatus {
  state: "idle" | "running" | "done" | "failed";
  total: number;
  processed: number;
  updated: number;
  failed: number;
  /** Частые причины неудач с количеством. */
  errors?: { reason: string; count: number }[];
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

/** Синонимы из поля формы «через запятую» → массив. */
export function parseSynonymsInput(value: string): string[] {
  return value.split(/[,;\n]/).map((v) => v.trim()).filter(Boolean);
}

export type ModerationKind = "character" | "image" | "video";
export type ModerationStatus = "visible" | "reported" | "hidden" | "deleted";

/** Элемент в разделе модерации. */
export interface ModerationItem {
  id: string;
  kind: ModerationKind;
  title: string;
  description: string;
  previewUrl: string | null;
  author: string | null;
  nsfw: boolean;
  createdAt: string;
  hiddenAt: string | null;
  hiddenReason: string | null;
  hiddenByName: string | null;
  openReports: number;
}

export interface ModerationSummary {
  hiddenCharacters: number;
  hiddenMedia: number;
  openReports: number;
}

/** Статистика общего кэша медиа (админка). */
export interface MediaCacheStats {
  days: number;
  deliveries: { generated: number; cache: number; coalesced: number; total: number };
  hitRate: number;
  savedGenerations: number;
  assets: number;
  blocked: number;
  pendingGenerations: number;
}

/** Вариант в пуле общего кэша медиа. */
export interface MediaCacheAsset {
  id: string;
  kind: "image" | "video";
  url: string;
  scope: "PUBLIC" | "OWNER";
  moderation: "ok" | "blocked";
  characterId: string | null;
  prompt: string | null;
  deliveries: number;
  createdAt: string;
}

/** Политика инициативных сообщений (AppSetting PROACTIVE_POLICY). */
export interface ProactivePolicy {
  enabled: boolean;
  delaysHours: number[];
  maxUnanswered: number;
  quietStart: number;
  quietEnd: number;
  dailyBudgetCredits: number;
  variants: { name: string; delayFactor: number; prompt: string }[];
}

/** Статистика инициативных сообщений по вариантам A/B. */
export interface ProactiveStats {
  days: number;
  scheduled: number;
  variants: { variant: string; sent: number; replied: number; replyRate: number }[];
}

/** Переопределение политики для клиентов бота (пустое поле — как в общей политике). */
export type ProactiveOverride = Partial<Pick<ProactivePolicy, "enabled" | "delaysHours" | "maxUnanswered" | "quietStart" | "quietEnd">>;

/** Результат запроса к AI-сервису в диагностике чата. */
export interface ChatDiagnosticsProbe {
  ok: boolean;
  status: number | null;
  ms: number;
  body: string;
}

/** Ответ POST /admin/chat-diagnostics. */
export interface ChatDiagnostics {
  checkedAt: string;
  aiBase: string;
  settings: {
    chatProvider: string;
    openrouterChatModelSaved: string | null;
    openrouterChatModelEffective: string;
    modelslabChatModel: string | null;
    openrouterKeySet: boolean;
    modelslabKeySet: boolean;
  };
  health: ChatDiagnosticsProbe;
  testReply: ChatDiagnosticsProbe;
  recentFailures: { id: string; createdAt: string; error: string | null; model: unknown }[];
}

export const admin = {
  /** Инициативные сообщения: политика и статистика (GET /admin/proactive). */
  async getProactive(days = 30): Promise<{ policy: ProactivePolicy; stats: ProactiveStats | null; statsError?: string | null }> {
    return apiFetch(`/admin/proactive?days=${days}`);
  },

  /** Изменить политику инициативных сообщений (PUT /admin/proactive). */
  async setProactive(policy: Partial<ProactivePolicy>): Promise<ProactivePolicy> {
    return apiFetch(`/admin/proactive`, { method: "PUT", body: JSON.stringify(policy) });
  },

  /** Получает все AppSettings (GET /admin/settings). */
  async getSettings(): Promise<AppSetting[]> {
    return apiFetch<AppSetting[]>("/admin/settings");
  },

  /**
   * Обновляет/создаёт настройки пачкой (PUT /admin/settings).
   * @param {Record<string, string>} settings - Словарь key→value
   */
  /**
   * Диагностика чата (POST /admin/chat-diagnostics): настройки, здоровье
   * AI-сервиса, тестовый ответ модели и последние ошибки чата.
   */
  async runChatDiagnostics(): Promise<ChatDiagnostics> {
    return apiFetch<ChatDiagnostics>("/admin/chat-diagnostics", { method: "POST" });
  },

  async upsertSettings(settings: Record<string, string>): Promise<AppSetting[]> {
    return apiFetch<AppSetting[]>("/admin/settings", {
      method: "PUT",
      body: JSON.stringify({ settings }),
    });
  },

  /** Список всех персонажей (GET /admin/characters). */
  async getCharacters(): Promise<Character[]> {
    return apiFetch<Character[]>("/admin/characters");
  },

  /**
   * Запускает фоновую генерацию SEO-описаний/slug для всех персонажей
   * (POST /admin/characters/backfill-seo).
   */
  async backfillCharacterSeo(): Promise<{ started: boolean; total: number }> {
    return apiFetch<{ started: boolean; total: number }>("/admin/characters/backfill-seo", {
      method: "POST",
    });
  },

  /** Фоновая генерация приветствий персонажей без них (limit — пробный прогон). */
  async backfillCharacterGreetings(limit?: number): Promise<{ started: boolean; total: number }> {
    return apiFetch<{ started: boolean; total: number }>(
      `/admin/characters/backfill-greetings${limit ? `?limit=${limit}` : ""}`,
      { method: "POST" },
    );
  },

  /** Сгенерировать приветствия персонажа (без сохранения) — для правки в форме. */
  async generateCharacterGreetings(id: string): Promise<Partial<Record<"en" | "ru" | "de" | "fr", string[]>>> {
    return apiFetch(`/admin/characters/${id}/greetings/generate`, { method: "POST" });
  },

  /** Один персонаж по ID (GET /admin/characters/:id). */
  async getCharacter(id: string): Promise<Character> {
    return apiFetch<Character>(`/admin/characters/${id}`);
  },

  /** Создаёт персонажа (POST /admin/characters). */
  async createCharacter(data: Partial<Character>): Promise<Character> {
    return apiFetch<Character>("/admin/characters", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /** Обновляет персонажа (PATCH /admin/characters/:id). */
  async updateCharacter(id: string, data: Partial<Character>): Promise<Character> {
    return apiFetch<Character>(`/admin/characters/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  /** Мягко удаляет персонажа (DELETE /admin/characters/:id). */
  async deleteCharacter(id: string): Promise<void> {
    return apiFetch(`/admin/characters/${id}`, { method: "DELETE" });
  },

  // ─── Блог ───────────────────────────────────────────────────

  /** Список всех записей блога, включая черновики (GET /admin/blog-posts). */
  async getBlogPosts(): Promise<BlogPost[]> {
    return apiFetch<BlogPost[]>("/admin/blog-posts");
  },

  /** Одна запись блога по ID (GET /admin/blog-posts/:id). */
  async getBlogPost(id: string): Promise<BlogPost> {
    return apiFetch<BlogPost>(`/admin/blog-posts/${id}`);
  },

  /** Создаёт запись блога (POST /admin/blog-posts). */
  async createBlogPost(data: Partial<BlogPost>): Promise<BlogPost> {
    return apiFetch<BlogPost>("/admin/blog-posts", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /** Обновляет запись блога (PATCH /admin/blog-posts/:id). */
  async updateBlogPost(id: string, data: Partial<BlogPost>): Promise<BlogPost> {
    return apiFetch<BlogPost>(`/admin/blog-posts/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  /** Очередь автоматических обложек блога. */
  async getBlogCovers(): Promise<BlogCoverStatus> {
    return apiFetch<BlogCoverStatus>("/admin/blog-posts/covers");
  },

  /** Поставить в очередь обложки всех записей без картинки. */
  async generateBlogCovers(): Promise<BlogCoverStatus> {
    return apiFetch<BlogCoverStatus>("/admin/blog-posts/covers", { method: "POST" });
  },

  async stopBlogCovers(): Promise<BlogCoverStatus> {
    return apiFetch<BlogCoverStatus>("/admin/blog-posts/covers", { method: "DELETE" });
  },

  /** Нарисовать обложку одной записи заново. */
  async regenerateBlogCover(id: string): Promise<BlogCoverStatus> {
    return apiFetch<BlogCoverStatus>(`/admin/blog-posts/${id}/cover`, { method: "POST" });
  },

  /** Мягко удаляет запись блога (DELETE /admin/blog-posts/:id). */
  async deleteBlogPost(id: string): Promise<void> {
    return apiFetch(`/admin/blog-posts/${id}`, { method: "DELETE" });
  },

  // ─── Голоса (ElevenLabs) ────────────────────────────────────

  /** Все голоса, включая неактивные (GET /admin/voices). */
  async getVoices(): Promise<Voice[]> {
    return apiFetch<Voice[]>("/admin/voices");
  },

  /** Создаёт голос (POST /admin/voices). */
  async createVoice(data: VoiceInput): Promise<Voice> {
    return apiFetch<Voice>("/admin/voices", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /** Обновляет голос (PATCH /admin/voices/:id). */
  async updateVoice(id: string, data: Partial<VoiceInput>): Promise<Voice> {
    return apiFetch<Voice>(`/admin/voices/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  /** Удаляет голос (DELETE /admin/voices/:id). */
  async deleteVoice(id: string): Promise<void> {
    return apiFetch(`/admin/voices/${id}`, { method: "DELETE" });
  },

  // ─── Автогенерация персонажей ───────────────────────────────

  /** Запускает фоновую автогенерацию N персонажей (POST /admin/autogen). */
  /** styleIds — id опций STYLE; пусто — все стили, поровну от count. */
  async startAutogen(count: number, contentMode?: "nsfw" | "sfw", styleIds?: string[]): Promise<AutogenTask> {
    return apiFetch<AutogenTask>("/admin/autogen", {
      method: "POST",
      body: JSON.stringify({ count, contentMode, styleIds }),
    });
  },

  /** Последние задачи автогенерации (GET /admin/autogen). */
  async getAutogenTasks(): Promise<AutogenTask[]> {
    return apiFetch<AutogenTask[]>("/admin/autogen");
  },

  /** Одна задача — для поллинга прогресса (GET /admin/autogen/:id). */
  async getAutogenTask(id: string): Promise<AutogenTask> {
    return apiFetch<AutogenTask>(`/admin/autogen/${id}`);
  },

  /** Пауза задачи (POST /admin/autogen/:id/pause). */
  async pauseAutogen(id: string): Promise<AutogenTask> {
    return apiFetch<AutogenTask>(`/admin/autogen/${id}/pause`, { method: "POST" });
  },

  /** Возобновление задачи (POST /admin/autogen/:id/resume). */
  async resumeAutogen(id: string): Promise<AutogenTask> {
    return apiFetch<AutogenTask>(`/admin/autogen/${id}/resume`, { method: "POST" });
  },

  /** Отмена задачи (POST /admin/autogen/:id/cancel). */
  async cancelAutogen(id: string): Promise<AutogenTask> {
    return apiFetch<AutogenTask>(`/admin/autogen/${id}/cancel`, { method: "POST" });
  },

  // ─── Автопереписка робота с персонажами (QA) ───

  /** Запускает автопереписку с выбранными персонажами (POST /admin/autochat). */
  async startAutochat(
    characterIds: string[],
    turnsPerChar: number,
    contentMode?: "nsfw" | "sfw",
  ): Promise<AutoChatTask> {
    return apiFetch<AutoChatTask>("/admin/autochat", {
      method: "POST",
      body: JSON.stringify({ characterIds, turnsPerChar, contentMode }),
    });
  },

  /** Последние задачи автопереписки (GET /admin/autochat). */
  async getAutochatTasks(): Promise<AutoChatTask[]> {
    return apiFetch<AutoChatTask[]>("/admin/autochat");
  },

  /** Одна задача — для поллинга прогресса (GET /admin/autochat/:id). */
  async getAutochatTask(id: string): Promise<AutoChatTask> {
    return apiFetch<AutoChatTask>(`/admin/autochat/${id}`);
  },

  /** Пауза задачи (POST /admin/autochat/:id/pause). */
  async pauseAutochat(id: string): Promise<AutoChatTask> {
    return apiFetch<AutoChatTask>(`/admin/autochat/${id}/pause`, { method: "POST" });
  },

  /** Возобновление задачи (POST /admin/autochat/:id/resume). */
  async resumeAutochat(id: string): Promise<AutoChatTask> {
    return apiFetch<AutoChatTask>(`/admin/autochat/${id}/resume`, { method: "POST" });
  },

  /** Отмена задачи (POST /admin/autochat/:id/cancel). */
  async cancelAutochat(id: string): Promise<AutoChatTask> {
    return apiFetch<AutoChatTask>(`/admin/autochat/${id}/cancel`, { method: "POST" });
  },

  /** Анализ поведения одного персонажа (POST /admin/autochat/:id/analyze/:characterId). */
  async analyzeAutochatCharacter(
    id: string,
    characterId: string,
  ): Promise<{ summary: string; findings: AutoChatFinding[]; messagesAnalyzed: number }> {
    return apiFetch<{ summary: string; findings: AutoChatFinding[]; messagesAnalyzed: number }>(
      `/admin/autochat/${id}/analyze/${characterId}`,
      { method: "POST" },
    );
  },

  /** Сводный вывод по задаче (POST /admin/autochat/:id/analyze-summary). */
  async analyzeAutochatSummary(id: string): Promise<{ summary: string; findings: AutoChatFinding[] }> {
    return apiFetch<{ summary: string; findings: AutoChatFinding[] }>(
      `/admin/autochat/${id}/analyze-summary`,
      { method: "POST" },
    );
  },

  /** Сохранённые анализы задачи (GET /admin/autochat/:id/analyses). */
  async getAutochatAnalyses(id: string): Promise<AutoChatAnalysis[]> {
    return apiFetch<AutoChatAnalysis[]>(`/admin/autochat/${id}/analyses`);
  },

  // ─── Автогенерация контента для персонажей (Вовлечённость) ───

  /** Запускает автогенерацию контента для выбранных персонажей (POST /admin/engagement-gen). */
  async startEngagementGen(
    characterIds: string[],
    imagesPerChar: number,
    videosPerChar: number,
    contentMode?: "nsfw" | "sfw",
  ): Promise<EngagementGenTask> {
    return apiFetch<EngagementGenTask>("/admin/engagement-gen", {
      method: "POST",
      body: JSON.stringify({ characterIds, imagesPerChar, videosPerChar, contentMode }),
    });
  },

  /** Последние задачи автогенерации контента (GET /admin/engagement-gen). */
  async getEngagementGenTasks(): Promise<EngagementGenTask[]> {
    return apiFetch<EngagementGenTask[]>("/admin/engagement-gen");
  },

  /** Одна задача — для поллинга прогресса (GET /admin/engagement-gen/:id). */
  async getEngagementGenTask(id: string): Promise<EngagementGenTask> {
    return apiFetch<EngagementGenTask>(`/admin/engagement-gen/${id}`);
  },

  /** Пауза задачи (POST /admin/engagement-gen/:id/pause). */
  async pauseEngagementGen(id: string): Promise<EngagementGenTask> {
    return apiFetch<EngagementGenTask>(`/admin/engagement-gen/${id}/pause`, { method: "POST" });
  },

  /** Возобновление задачи (POST /admin/engagement-gen/:id/resume). */
  async resumeEngagementGen(id: string): Promise<EngagementGenTask> {
    return apiFetch<EngagementGenTask>(`/admin/engagement-gen/${id}/resume`, { method: "POST" });
  },

  /** Отмена задачи (POST /admin/engagement-gen/:id/cancel). */
  async cancelEngagementGen(id: string): Promise<EngagementGenTask> {
    return apiFetch<EngagementGenTask>(`/admin/engagement-gen/${id}/cancel`, { method: "POST" });
  },

  /**
   * Список пользователей с фильтрацией и пагинацией (GET /admin/users).
   * @param params.search - Поиск по email/nickname
   * @param params.limit - Количество записей
   * @param params.offset - Смещение (для offset-pagination)
   */
  async getUsers(params?: {
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ users: AdminUser[]; total: number }> {
    const query = new URLSearchParams();
    if (params?.search) query.set("search", params.search);
    if (params?.limit != null) query.set("limit", String(params.limit));
    if (params?.offset != null) query.set("offset", String(params.offset));
    const qs = query.toString();
    return apiFetch(`/admin/users${qs ? `?${qs}` : ""}`);
  },

  /**
   * Обновляет роль или подписку пользователя (PATCH /admin/users/:id).
   * @param {string} id - UUID пользователя
   * @param data.subscription - Новый тарифный план
   * @param data.role - Новая роль ("user" | "admin")
   */
  async updateUser(
    id: string,
    data: { subscription?: string; role?: string },
  ): Promise<AdminUser> {
    return apiFetch(`/admin/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  /**
   * Сбрасывает суточные лимиты пользователя (DELETE /admin/users/:id/limits).
   * Удаляет все UsageCounter записи для данного пользователя.
   */
  async resetUserLimits(id: string): Promise<void> {
    return apiFetch(`/admin/users/${id}/limits`, { method: "DELETE" });
  },

  async deleteUser(id: string): Promise<void> {
    return apiFetch(`/admin/users/${id}`, { method: "DELETE" });
  },

  /** Новый пароль пользователю (POST /admin/users/:id/password). Администраторам — запрещено сервером. */
  async setUserPassword(id: string, newPassword: string): Promise<{ emailVerified: boolean }> {
    return apiFetch(`/admin/users/${id}/password`, {
      method: "POST",
      body: JSON.stringify({ newPassword }),
    });
  },

  async getUserStats(id: string): Promise<AdminUserDetailedStats> {
    return apiFetch<AdminUserDetailedStats>(`/admin/users/${id}/stats`);
  },

  /** Кошелёк пользователя и последние операции (GET /admin/users/:id/wallet). */
  async getUserWallet(id: string): Promise<WalletSummary & { ledger: LedgerEntry[] }> {
    return apiFetch(`/admin/users/${id}/wallet`);
  },

  /**
   * Начисление (+) или корректировка (−) кредитов (POST /admin/users/:id/credits).
   * idempotencyKey защищает от двойного начисления при повторной отправке.
   */
  async creditUser(
    id: string,
    amount: number,
    reason: string,
    idempotencyKey: string,
  ): Promise<{ entry: LedgerEntry; wallet: WalletSummary }> {
    return apiFetch(`/admin/users/${id}/credits`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ amount, reason }),
    });
  },

  /** Действующие цены, история версий и флаги биллинга (GET /admin/billing/prices). */
  async getBillingPrices(): Promise<{
    active: { version: number; items: PriceItems; effectiveFrom: string | null };
    versions: { id: string; version: number; items: PriceItems; effectiveFrom: string; createdAt: string }[];
    enforced: boolean;
    welcomeBonus: number;
  }> {
    return apiFetch(`/admin/billing/prices`);
  },

  /** Сохраняет новую версию цен (PUT /admin/billing/prices). */
  async setBillingPrices(items: PriceItems): Promise<{ version: number; items: PriceItems }> {
    return apiFetch(`/admin/billing/prices`, { method: "PUT", body: JSON.stringify({ items }) });
  },

  /** Сверка кошельков с журналом (GET /admin/billing/reconcile). */
  /** Модерация контента (роли admin и moderator). */
  async getModerationSummary(): Promise<ModerationSummary> {
    return apiFetch("/admin/moderation/summary");
  },

  async getModerationItems(params: { kind: ModerationKind; status: ModerationStatus; search?: string; page?: number; limit?: number }): Promise<{ items: ModerationItem[]; total: number }> {
    const q = new URLSearchParams({ kind: params.kind, status: params.status });
    if (params.search) q.set("search", params.search);
    if (params.page) q.set("page", String(params.page));
    if (params.limit) q.set("limit", String(params.limit));
    return apiFetch(`/admin/moderation/items?${q.toString()}`);
  },

  async moderateContent(kind: ModerationKind, body: { action: "hide" | "restore" | "delete"; ids: string[]; reason?: string }): Promise<{ updated: number }> {
    return apiFetch(`/admin/moderation/${kind === "character" ? "characters" : "media"}`, { method: "POST", body: JSON.stringify(body) });
  },

  async getMediaCacheStats(days = 30): Promise<MediaCacheStats> {
    return apiFetch(`/admin/media-cache/stats?days=${days}`);
  },

  async getMediaCacheAssets(params: { page?: number; moderation?: "ok" | "blocked"; kind?: "image" | "video" } = {}): Promise<{
    total: number;
    page: number;
    limit: number;
    items: MediaCacheAsset[];
  }> {
    const q = new URLSearchParams();
    if (params.page) q.set("page", String(params.page));
    if (params.moderation) q.set("moderation", params.moderation);
    if (params.kind) q.set("kind", params.kind);
    return apiFetch(`/admin/media-cache/assets?${q.toString()}`);
  },

  async setMediaCacheModeration(id: string, moderation: "ok" | "blocked"): Promise<{ id: string; moderation: string }> {
    return apiFetch(`/admin/media-cache/assets/${id}`, { method: "PATCH", body: JSON.stringify({ moderation }) });
  },

  async reconcileBilling(): Promise<{
    checked: number;
    mismatches: {
      walletId: string;
      ownerUserId: string;
      balance: number;
      reserved: number;
      ledgerBalance: number;
      ledgerReserved: number;
      heldReserved: number;
    }[];
  }> {
    return apiFetch(`/admin/billing/reconcile`);
  },

  /**
   * Список жалоб с фильтрами и пагинацией (GET /admin/reports).
   */
  async getReports(params?: {
    search?: string;
    characterId?: string;
    reason?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ reports: AdminReport[]; total: number }> {
    const query = new URLSearchParams();
    if (params?.search) query.set("search", params.search);
    if (params?.characterId) query.set("characterId", params.characterId);
    if (params?.reason) query.set("reason", params.reason);
    if (params?.status) query.set("status", params.status);
    if (params?.limit != null) query.set("limit", String(params.limit));
    if (params?.offset != null) query.set("offset", String(params.offset));
    const qs = query.toString();
    return apiFetch(`/admin/reports${qs ? `?${qs}` : ""}`);
  },

  /** Меняет статус жалобы (PATCH /admin/reports/:id). */
  async updateReportStatus(id: string, status: string): Promise<{ id: string; status: string }> {
    return apiFetch(`/admin/reports/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
  },

  /** Удаляет жалобу (DELETE /admin/reports/:id). */
  async deleteReport(id: string): Promise<void> {
    return apiFetch(`/admin/reports/${id}`, { method: "DELETE" });
  },

  async getCharacterOptions(category?: string): Promise<CharacterOption[]> {
    const q = category ? `?category=${category}` : "";
    return apiFetch<CharacterOption[]>(`/admin/character-options${q}`);
  },

  async createCharacterOption(data: { category: string; name: string; prompt?: string; imageUrl?: string; imageThumbKey?: string; imageFullKey?: string; order?: number; generationStyle?: string; nsfw?: boolean; synonyms?: string[] }): Promise<CharacterOption> {
    return apiFetch<CharacterOption>("/admin/character-options", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updateCharacterOption(id: string, data: { category?: string; name?: string; prompt?: string; imageUrl?: string; imageThumbKey?: string; imageFullKey?: string; order?: number; generationStyle?: string; nsfw?: boolean; active?: boolean; synonyms?: string[] }): Promise<CharacterOption> {
    return apiFetch<CharacterOption>(`/admin/character-options/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  async deleteCharacterOption(id: string): Promise<void> {
    return apiFetch(`/admin/character-options/${id}`, { method: "DELETE" });
  },

  async getAppearanceCategories(tab?: string): Promise<AppearanceCategory[]> {
    const q = tab ? `?tab=${tab}` : "";
    return apiFetch<AppearanceCategory[]>(`/admin/appearance-categories${q}`);
  },

  async createAppearanceCategory(data: { tab: string; name: string; order?: number }): Promise<AppearanceCategory> {
    return apiFetch<AppearanceCategory>("/admin/appearance-categories", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updateAppearanceCategory(id: string, data: { tab?: string; name?: string; order?: number }): Promise<AppearanceCategory> {
    return apiFetch<AppearanceCategory>(`/admin/appearance-categories/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  async deleteAppearanceCategory(id: string): Promise<void> {
    return apiFetch(`/admin/appearance-categories/${id}`, { method: "DELETE" });
  },

  async getAppearanceOptions(categoryId?: string): Promise<AppearanceOption[]> {
    const q = categoryId ? `?categoryId=${categoryId}` : "";
    return apiFetch<AppearanceOption[]>(`/admin/appearance-options${q}`);
  },

  async createAppearanceOption(data: { categoryId: string; name: string; prompt?: string; imageUrl?: string; imageThumbKey?: string; imageFullKey?: string; order?: number; nsfw?: boolean; synonyms?: string[] }): Promise<AppearanceOption> {
    return apiFetch<AppearanceOption>("/admin/appearance-options", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updateAppearanceOption(id: string, data: { categoryId?: string; name?: string; prompt?: string; imageUrl?: string; imageThumbKey?: string; imageFullKey?: string; order?: number; nsfw?: boolean; active?: boolean; synonyms?: string[] }): Promise<AppearanceOption> {
    return apiFetch<AppearanceOption>(`/admin/appearance-options/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  async deleteAppearanceOption(id: string): Promise<void> {
    return apiFetch(`/admin/appearance-options/${id}`, { method: "DELETE" });
  },

  async getPoseCategories(tab?: string): Promise<PoseCategory[]> {
    const q = tab ? `?tab=${tab}` : "";
    return apiFetch<PoseCategory[]>(`/admin/pose-categories${q}`);
  },

  async createPoseCategory(data: { tab: string; name: string; order?: number }): Promise<PoseCategory> {
    return apiFetch<PoseCategory>("/admin/pose-categories", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updatePoseCategory(id: string, data: { tab?: string; name?: string; order?: number }): Promise<PoseCategory> {
    return apiFetch<PoseCategory>(`/admin/pose-categories/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  async deletePoseCategory(id: string): Promise<void> {
    return apiFetch(`/admin/pose-categories/${id}`, { method: "DELETE" });
  },

  async getPoseOptions(categoryId?: string): Promise<PoseOption[]> {
    const q = categoryId ? `?categoryId=${categoryId}` : "";
    return apiFetch<PoseOption[]>(`/admin/pose-options${q}`);
  },

  async createPoseOption(data: { categoryId: string; name: string; prompt?: string; imageUrl?: string; imageThumbKey?: string; imageFullKey?: string; order?: number; nsfw?: boolean; synonyms?: string[] }): Promise<PoseOption> {
    return apiFetch<PoseOption>("/admin/pose-options", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updatePoseOption(id: string, data: { categoryId?: string; name?: string; prompt?: string; imageUrl?: string; imageThumbKey?: string; imageFullKey?: string; order?: number; nsfw?: boolean; active?: boolean; synonyms?: string[] }): Promise<PoseOption> {
    return apiFetch<PoseOption>(`/admin/pose-options/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  async deletePoseOption(id: string): Promise<void> {
    return apiFetch(`/admin/pose-options/${id}`, { method: "DELETE" });
  },

  async getSceneCategories(tab?: string): Promise<SceneCategory[]> {
    const q = tab ? `?tab=${tab}` : "";
    return apiFetch<SceneCategory[]>(`/admin/scene-categories${q}`);
  },

  async createSceneCategory(data: { tab: string; name: string; order?: number }): Promise<SceneCategory> {
    return apiFetch<SceneCategory>("/admin/scene-categories", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updateSceneCategory(id: string, data: { tab?: string; name?: string; order?: number }): Promise<SceneCategory> {
    return apiFetch<SceneCategory>(`/admin/scene-categories/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  async deleteSceneCategory(id: string): Promise<void> {
    return apiFetch(`/admin/scene-categories/${id}`, { method: "DELETE" });
  },

  async getSceneOptions(categoryId?: string): Promise<SceneOption[]> {
    const q = categoryId ? `?categoryId=${categoryId}` : "";
    return apiFetch<SceneOption[]>(`/admin/scene-options${q}`);
  },

  async createSceneOption(data: { categoryId: string; name: string; prompt?: string; imageUrl?: string; imageThumbKey?: string; imageFullKey?: string; order?: number; nsfw?: boolean; synonyms?: string[] }): Promise<SceneOption> {
    return apiFetch<SceneOption>("/admin/scene-options", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updateSceneOption(id: string, data: { categoryId?: string; name?: string; prompt?: string; imageUrl?: string; imageThumbKey?: string; imageFullKey?: string; order?: number; nsfw?: boolean; active?: boolean; synonyms?: string[] }): Promise<SceneOption> {
    return apiFetch<SceneOption>(`/admin/scene-options/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  async deleteSceneOption(id: string): Promise<void> {
    return apiFetch(`/admin/scene-options/${id}`, { method: "DELETE" });
  },

  async getCameraOptions(section?: string): Promise<CameraOption[]> {
    const q = section ? `?section=${section}` : "";
    return apiFetch<CameraOption[]>(`/admin/camera-options${q}`);
  },

  async createCameraOption(data: { section: string; name: string; prompt?: string; imageUrl?: string; imageThumbKey?: string; imageFullKey?: string; order?: number; nsfw?: boolean; synonyms?: string[] }): Promise<CameraOption> {
    return apiFetch<CameraOption>("/admin/camera-options", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updateCameraOption(id: string, data: { section?: string; name?: string; prompt?: string; imageUrl?: string; imageThumbKey?: string; imageFullKey?: string; order?: number; nsfw?: boolean; active?: boolean; synonyms?: string[] }): Promise<CameraOption> {
    return apiFetch<CameraOption>(`/admin/camera-options/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  async deleteCameraOption(id: string): Promise<void> {
    return apiFetch(`/admin/camera-options/${id}`, { method: "DELETE" });
  },

  /**
   * Загружает оригинал картинки опции — API ресайзит в WebP (thumb+full)
   * и складывает в S3. Возвращает ключи S3 для сохранения в опции.
   */
  async uploadOptionImage(file: File): Promise<{ thumbKey: string; fullKey: string }> {
    const tokens = (typeof window !== "undefined")
      ? { accessToken: localStorage.getItem("accessToken") }
      : null;
    const formData = new FormData();
    formData.append("file", file);
    const res = await fetch(`${API_BASE}/admin/upload-option-image`, {
      method: "POST",
      headers: tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : undefined,
      body: formData,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new ApiError(res.status, body.message || res.statusText, body);
    }
    return res.json();
  },

  async getGenerations(params?: { type?: string; limit?: number; offset?: number; search?: string }): Promise<{ items: any[]; total: number }> {
    const qs = new URLSearchParams();
    if (params?.type) qs.set("type", params.type);
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.offset) qs.set("offset", String(params.offset));
    if (params?.search) qs.set("search", params.search);
    return apiFetch(`/admin/generations?${qs}`);
  },

  /**
   * Скачивает CSV со всеми опциями генерации (название, промпт, имена картинок).
   * Возвращает Blob-файл, поэтому идём мимо apiFetch (тот парсит JSON).
   */

  /** Запустить автогенерацию синонимов опций (POST /admin/option-synonyms/generate). */
  async generateOptionSynonyms(overwrite = false): Promise<OptionSynonymsStatus> {
    return apiFetch(`/admin/option-synonyms/generate`, { method: "POST", body: JSON.stringify({ overwrite }) });
  },

  /** Описать аватары персонажей без промпта внешности (POST /admin/character-identity/describe). */
  async describeCharacterAvatars(): Promise<CharacterIdentityStatus> {
    return apiFetch(`/admin/character-identity/describe`, { method: "POST" });
  },

  /** Прогресс описания аватаров (GET /admin/character-identity/status). */
  async getCharacterIdentityStatus(): Promise<CharacterIdentityStatus> {
    return apiFetch(`/admin/character-identity/status`);
  },

  /** Прогресс автогенерации синонимов (GET /admin/option-synonyms/status). */
  async getOptionSynonymsStatus(): Promise<OptionSynonymsStatus> {
    return apiFetch(`/admin/option-synonyms/status`);
  },
  async exportGenerationOptions(): Promise<void> {
    const accessToken = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
    const res = await fetch(`${API_BASE}/admin/generation-options/export`, {
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
    });
    if (!res.ok) throw new ApiError(res.status, `Export failed: ${res.status}`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `generation-options-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  /** Список генераций + разбивка по моделям для расходов (GET /admin/generation-costs). */
  async getGenerationCosts(params?: {
    type?: string;
    model?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }): Promise<GenerationCosts> {
    const qs = new URLSearchParams();
    if (params?.type) qs.set("type", params.type);
    if (params?.model) qs.set("model", params.model);
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    if (params?.limit != null) qs.set("limit", String(params.limit));
    if (params?.offset != null) qs.set("offset", String(params.offset));
    const q = qs.toString();
    return apiFetch<GenerationCosts>(`/admin/generation-costs${q ? `?${q}` : ""}`);
  },

  /** Финансовая модель с допущениями по умолчанию (GET /admin/finance-model). */
  async getFinanceModel(): Promise<{ data: FinanceData; result: FinanceResult }> {
    return apiFetch("/admin/finance-model");
  },

  /** Пересчёт финансовой модели по допущениям (POST /admin/finance-model/calculate). */
  async calculateFinanceModel(assumptions: Partial<FinanceAssumptions>): Promise<{ data: FinanceData; result: FinanceResult }> {
    return apiFetch("/admin/finance-model/calculate", { method: "POST", body: JSON.stringify({ assumptions }) });
  },

  /** Себестоимость моделей с источником цены (GET /admin/model-pricing). */
  async getModelPricing(): Promise<{ models: ModelPrice[] }> {
    return apiFetch<{ models: ModelPrice[] }>("/admin/model-pricing");
  },

  /** Сохраняет цены моделей, заданные вручную (PUT /admin/model-pricing). */
  async saveModelPricing(
    prices: Record<string, { price: number | null; outputPrice?: number | null; locked?: boolean }>,
  ): Promise<{ models: ModelPrice[] }> {
    return apiFetch<{ models: ModelPrice[] }>("/admin/model-pricing", {
      method: "PUT",
      body: JSON.stringify({ prices }),
    });
  },

  /** Загружает цены с сайтов провайдеров (POST /admin/model-pricing/refresh). */
  async refreshModelPricing(): Promise<ModelPricingRefreshResult> {
    return apiFetch<ModelPricingRefreshResult>("/admin/model-pricing/refresh", { method: "POST" });
  },

  // ─── Engagement (накрутка лайков + автокомментарии) ─────────

  async setBoostLikes(targetType: "character" | "short", targetIds: string[], boostLikes: number): Promise<{ targetType: string; count: number; boostLikes: number }> {
    return apiFetch("/admin/engagement/boost-likes", {
      method: "POST",
      body: JSON.stringify({ targetType, targetIds, boostLikes }),
    });
  },

  /** Запускает фоновую генерацию автокомментариев; прогресс — getCommentJob. */
  async generateComments(targetType: "character" | "short", targetIds: string[], count: number): Promise<CommentGenJob> {
    return apiFetch("/admin/engagement/comments", {
      method: "POST",
      body: JSON.stringify({ targetType, targetIds, count }),
    });
  },

  async getCommentJob(id: string): Promise<CommentGenJob> {
    return apiFetch(`/admin/engagement/comments/jobs/${id}`);
  },

  /** Удаляет комментарии бот-пользователей у выбранных целей. */
  async deleteBotComments(targetType: "character" | "short", targetIds: string[]): Promise<{ deleted: number }> {
    return apiFetch("/admin/engagement/comments/delete-bots", {
      method: "POST",
      body: JSON.stringify({ targetType, targetIds }),
    });
  },

  // ─── Gen Test (тестовый перебор генераций) ─────────────────

  async startGenTest(body: {
    characterId: string;
    mode: "img2img" | "txt2img";
    concurrency: number;
    seed?: number;
    denoise?: number;
    maxCombos?: number;
    engine?: "sdxl" | "kontext";
    selections: Record<string, string[]>;
  }): Promise<GenTestTask> {
    return apiFetch("/admin/gentest", { method: "POST", body: JSON.stringify(body) });
  },

  async getGenTests(): Promise<GenTestTask[]> {
    return apiFetch("/admin/gentest");
  },

  async getGenTest(id: string): Promise<{ task: GenTestTask; items: GenTestItem[] }> {
    return apiFetch(`/admin/gentest/${id}`);
  },

  async cancelGenTest(id: string): Promise<GenTestTask> {
    return apiFetch(`/admin/gentest/${id}/cancel`, { method: "POST" });
  },

  async resumeGenTest(id: string): Promise<GenTestTask> {
    return apiFetch(`/admin/gentest/${id}/resume`, { method: "POST" });
  },

  // ─── Civitai AIR ───────────────────────────────────────────

  async resolveCivitaiAir(url: string): Promise<{
    air: string;
    base: "sd1" | "sdxl" | "flux1" | "zimage" | "grok" | "krea2" | "anima";
    width: number;
    height: number;
    modelName?: string;
    baseModel?: string;
    cfgScale?: number;
    steps?: number;
    sampler?: string;
    scheduler?: string;
    clipSkip?: number;
  }> {
    return apiFetch(`/admin/civitai/resolve-air?url=${encodeURIComponent(url)}`);
  },

  async civitaiRawTest(payload: unknown): Promise<{ httpStatus: number; ok: boolean; body: unknown }> {
    return apiFetch(`/admin/civitai/raw-test`, { method: "POST", body: JSON.stringify({ payload }) });
  },

  async civitaiWorkflowStatus(id: string): Promise<{ httpStatus: number; ok: boolean; body: unknown }> {
    return apiFetch(`/admin/civitai/workflow/${encodeURIComponent(id)}`);
  },

  async civitaiResourceInfo(air: string): Promise<{ httpStatus: number; ok: boolean; body: unknown }> {
    return apiFetch(`/admin/civitai/resource-info?air=${encodeURIComponent(air)}`);
  },

  async civitaiObjectInfo(url: string): Promise<{ httpStatus: number; ok: boolean; body: unknown }> {
    return apiFetch(`/admin/civitai/object-info?url=${encodeURIComponent(url)}`);
  },
};

// ─── Chat API ────────────────────────────────────────────────

/**
 * Чат-сессия (список чатов пользователя).
 * Включает последнее сообщение для превью в сайдбаре.
 */
export interface ChatSession {
  id: string;
  title: string | null;
  character: { id: string; name: string; avatarUrl: string | null };
  lastMessage: { content: string; role: string; createdAt: string } | null;
  lastMessageAt: string | null;
  createdAt: string;
  /** ID выбранного чат-профиля (персоны), который персонаж учитывает в диалоге. */
  chatProfileId?: string | null;
  /** Всего сообщений ассистента в чате (для бейджа непрочитанных на клиенте). */
  assistantCount?: number;
  /** Непрочитанные сообщения персонажа (сервер; сбрасывается chats.markRead). */
  unreadCount?: number;
  /** Может ли персонаж писать первым в этом чате. */
  proactiveEnabled?: boolean;
}

/** Чат-профиль (персона) пользователя. */
export interface ChatProfile {
  id: string;
  userId: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

/** CRUD-методы для чат-профилей пользователя (/chat-profiles). */
export const chatProfiles = {
  /** Список профилей текущего пользователя (GET /chat-profiles). */
  async list(): Promise<ChatProfile[]> {
    return apiFetch<ChatProfile[]>("/chat-profiles");
  },

  /** Создаёт новый профиль (POST /chat-profiles). */
  async create(data: { name: string; description: string }): Promise<ChatProfile> {
    return apiFetch<ChatProfile>("/chat-profiles", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /** Обновляет профиль (PATCH /chat-profiles/:id). */
  async update(id: string, data: { name?: string; description?: string }): Promise<ChatProfile> {
    return apiFetch<ChatProfile>(`/chat-profiles/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  /** Удаляет профиль (DELETE /chat-profiles/:id). */
  async remove(id: string): Promise<void> {
    return apiFetch(`/chat-profiles/${id}`, { method: "DELETE" });
  },
};

/**
 * Сообщение в чате.
 * role: "user" | "assistant" | "system"
 * type: "text" | "voice" (для голосовых сообщений)
 * mediaUrl: URL аудиофайла TTS (S3/MinIO) если есть
 */
export interface Message {
  id: string;
  role: string;
  content: string;
  type: string;
  mediaUrl: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

/**
 * CRUD-методы для чатов и сообщений.
 * Списки используют cursor-based pagination (nextCursor для подгрузки старых сообщений).
 */
export const chats = {
  /**
   * Создаёт новый чат с персонажем (POST /chats).
   * @param {string} characterId - UUID персонажа
   * @param {string} [title] - Название чата (опционально)
   */
  async create(characterId: string, title?: string): Promise<ChatSession> {
    return apiFetch<ChatSession>("/chats", {
      method: "POST",
      body: JSON.stringify({ characterId, title }),
    });
  },

  /**
   * Список чатов пользователя с cursor pagination (GET /chats).
   * @param {string} [cursor] - ID последнего полученного чата (для следующей страницы)
   * @returns items — чаты, nextCursor — курсор для следующей страницы (null если конец)
   */
  async list(cursor?: string): Promise<{ items: ChatSession[]; nextCursor: string | null }> {
    const params = cursor ? `?cursor=${cursor}` : "";
    return apiFetch(`/chats${params}`);
  },

  /** Отметить чат прочитанным (POST /chats/:id/read). */
  async markRead(chatId: string): Promise<void> {
    return apiFetch(`/chats/${chatId}/read`, { method: "POST" });
  },

  /** Вкл/выкл сообщения персонажа первой (POST /chats/:id/proactive). */
  async setProactive(chatId: string, enabled: boolean): Promise<void> {
    return apiFetch(`/chats/${chatId}/proactive`, { method: "POST", body: JSON.stringify({ enabled }) });
  },

  /** Данные одного чата (GET /chats/:id). Проверяет владельца (IDOR protection). */
  async get(id: string) {
    return apiFetch(`/chats/${id}`);
  },

  /**
   * Обновляет чат (PATCH /chats/:id): название и/или выбранный чат-профиль.
   * Передайте chatProfileId: null, чтобы сбросить профиль ("без профиля").
   */
  async update(id: string, data: { title?: string; chatProfileId?: string | null }) {
    return apiFetch(`/chats/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  /** Мягко удаляет чат (DELETE /chats/:id). */
  async remove(id: string): Promise<void> {
    return apiFetch(`/chats/${id}`, { method: "DELETE" });
  },

  /**
   * Список сообщений с cursor pagination (GET /chats/:id/messages).
   * Возвращает в хронологическом порядке (старые сначала).
   * @param {string} chatId - ID чата
   * @param {string} [cursor] - Курсор для подгрузки более старых сообщений
   */
  async getMessages(
    chatId: string,
    cursor?: string,
  ): Promise<{ items: Message[]; nextCursor: string | null }> {
    const params = cursor ? `?cursor=${cursor}` : "";
    return apiFetch(`/chats/${chatId}/messages${params}`);
  },

  /** Мягко удаляет сообщение (DELETE /chats/:chatId/messages/:messageId). */
  async deleteMessage(chatId: string, messageId: string): Promise<void> {
    return apiFetch(`/chats/${chatId}/messages/${messageId}`, {
      method: "DELETE",
    });
  },

  /** Сбрасывает чат (POST /chats/:id/reset): история очищается, чат остаётся. */
  async reset(chatId: string): Promise<void> {
    return apiFetch(`/chats/${chatId}/reset`, { method: "POST" });
  },

  /**
   * Фото персонажа, сгенерированные в чате (GET /chats/:id/gallery), старые → новые.
   * Включает фото, скрытые сбросом чата; аватар сюда не входит.
   */
  async getGallery(chatId: string): Promise<ChatGalleryImage[]> {
    return apiFetch(`/chats/${chatId}/gallery`);
  },
};

/** Фото из галереи персонажа в чате (GET /chats/:id/gallery). */
export interface ChatGalleryImage {
  id: string;
  content: string;
  mediaUrl: string;
  createdAt: string;
}

// ─── SSE: edit message (updates content + streams new AI response) ───

/**
 * Редактирует пользовательское сообщение и стримит новый AI-ответ (PATCH /chats/:chatId/messages/:messageId).
 *
 * SSE-формат ответа (построчно):
 * - `data: {"content":"текст"}` — дельта AI-ответа
 * - `data: {"error":"..."}` — ошибка
 * - `data: {"done":true}` — завершение (альтернатива [DONE])
 * - `data: [DONE]` — конец потока
 *
 * @param {string} chatId - ID чата
 * @param {string} messageId - ID редактируемого сообщения
 * @param {string} content - Новый текст сообщения
 * @param {(text: string) => void} onDelta - Коллбэк для каждого чанка AI-ответа
 * @param {() => void} onDone - Коллбэк при завершении стрима
 * @param {(err: string, code?: number) => void} onError - Коллбэк при ошибке
 * @returns {AbortController} Контроллер для отмены запроса (controller.abort())
 */
export function streamEditMessage(
  chatId: string,
  messageId: string,
  content: string,
  onDelta: (text: string) => void,
  onDone: () => void,
  onError: (err: string, code?: number, body?: any) => void,
): AbortController {
  const controller = new AbortController();
  const tokens = getTokens();

  fetch(`${API_BASE}/chats/${chatId}/messages/${messageId}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : {}),
    },
    body: JSON.stringify({ content }),
    signal: controller.signal,
  })
    .then(async (res) => {
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({ error: "Request failed" }));
        onError(err.error || err.message || res.statusText, res.status, err);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const text = decoder.decode(value, { stream: true });
        const lines = text.split("\n");
        for (const line of lines) {
          if (line === "data: [DONE]") {
            onDone();
            return;
          }
          if (line.startsWith("data: ")) {
            try {
              const parsed = JSON.parse(line.slice(6));
              if (parsed.content) onDelta(parsed.content);
              if (parsed.error) onError(parsed.error);
              if (parsed.done) onDone();
            } catch {
              // ignore malformed SSE lines
            }
          }
        }
      }
      onDone();
    })
    .catch((err) => {
      if (err.name !== "AbortError") {
        onError(err.message);
      }
    })
    // Ответ мог списать кредиты — обновляем баланс в хедере.
    .finally(notifyWalletChanged);

  return controller;
}

export interface CreateCharacterFormData {
  name: string;
  surname?: string;
  age: number;
  gender: string;
  orientation: string;
  style: string;
  nationality?: string;
  language?: string;
  ethnicity?: string;
  voice?: string;
  voiceId?: string;
  eyeColor?: string;
  hairStyle?: string;
  hairColor?: string;
  bodyType?: string;
  breastSize?: string;
  buttSize?: string;
  personality?: string;
  relationshipType?: string;
  familyStatus?: string;
  lifestyle?: string;
  work?: string[];
  hobbies?: string[];
  kinks?: string[];
  childhoodMemory?: string;
  lifeStory?: string;
  phobias?: string;
  /** Свободные уточнения внешности и лица (шаг 9 мастера). */
  customAppearance?: string;
  customFace?: string;
  avatarUrl?: string;
  /** Точный промпт показанного аватара (для совпадения образа в чате/генерации). */
  avatarPrompt?: string;
  /** Seed показанного аватара (для совпадения внешности). */
  avatarSeed?: number;
  /** Чекпоинт показанного аватара (Civitai AIR) — чтобы генерация шла на той же модели. */
  avatarModel?: string;
  /** Режим контента при создании: "nsfw" | "sfw". */
  contentMode?: "nsfw" | "sfw";
}

export interface CharacterFacetGroup {
  group: string;
  options: { value: string; count: number }[];
}

export const characters = {
  async listPublic(params?: {
    search?: string;
    gender?: string;
    style?: string;
    createdBy?: string;
    createdByUserId?: string;
    sortBy?: string;
    tags?: string[];
    /** "18-25" | "26-35" | "36-45" | "46+" — по personality.age */
    ageRange?: string;
    page?: number;
    limit?: number;
  }): Promise<{ items: Character[]; total: number }> {
    const query = new URLSearchParams();
    if (params?.ageRange) query.set("ageRange", params.ageRange);
    if (params?.search) query.set("search", params.search);
    if (params?.gender) query.set("gender", params.gender);
    if (params?.style) query.set("style", params.style);
    if (params?.createdBy) query.set("createdBy", params.createdBy);
    if (params?.createdByUserId) query.set("createdByUserId", params.createdByUserId);
    if (params?.sortBy) query.set("sortBy", params.sortBy);
    if (params?.tags?.length) query.set("tags", params.tags.join(","));
    if (params?.page) query.set("page", String(params.page));
    if (params?.limit) query.set("limit", String(params.limit));
    query.set("mode", getClientContentMode());
    const qs = query.toString();
    return apiFetch<{ items: Character[]; total: number }>(`/characters${qs ? `?${qs}` : ""}`);
  },

  /** Фильтры каталога по группам; значение для listPublic({ tags }) — `группа:значение`. */
  async getFilters(): Promise<CharacterFacetGroup[]> {
    return apiFetch<CharacterFacetGroup[]>(`/characters/filters?mode=${getClientContentMode()}`);
  },

  async getTags(): Promise<{ tag: string; count: number }[]> {
    return apiFetch<{ tag: string; count: number }[]>(`/characters/tags?mode=${getClientContentMode()}`);
  },

  async listMy(): Promise<Character[]> {
    return apiFetch<Character[]>("/characters/my");
  },

  async getOne(id: string): Promise<Character> {
    return apiFetch<Character>(`/characters/${id}`);
  },

  async getStories(): Promise<{ items: StoryCharacter[] }> {
    return apiFetch<{ items: StoryCharacter[] }>(`/characters/stories?mode=${getClientContentMode()}`);
  },

  async getStory(id: string): Promise<{
    character: { id: string; name: string; avatarUrl: string | null } | null;
    items: StoryImage[];
  }> {
    return apiFetch(`/characters/${id}/story`);
  },

  /** Последние 5 изображений из чатов всех пользователей + общий счётчик. */
  async getImages(id: string): Promise<{ count: number; items: StoryImage[] }> {
    return apiFetch(`/characters/${id}/images`);
  },

  async create(data: CreateCharacterFormData): Promise<Character> {
    return apiFetch<Character>("/characters", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
};

// ─── Likes API ──────────────────────────────────────────────

export const likes = {
  async toggle(targetType: string, targetId: string): Promise<{ liked: boolean; count: number }> {
    return apiFetch<{ liked: boolean; count: number }>("/likes/toggle", {
      method: "POST",
      body: JSON.stringify({ targetType, targetId }),
    });
  },

  async getStatus(targetType: string, targetId: string): Promise<{ liked: boolean; count: number }> {
    return apiFetch<{ liked: boolean; count: number }>(
      `/likes/status?targetType=${targetType}&targetId=${targetId}`,
    );
  },

  async getCount(targetType: string, targetId: string): Promise<{ count: number }> {
    return apiFetch<{ count: number }>(
      `/likes/count?targetType=${targetType}&targetId=${targetId}`,
    );
  },

  async batchStatus(
    targetType: string,
    targetIds: string[],
  ): Promise<Record<string, { liked: boolean; count: number }>> {
    return apiFetch<Record<string, { liked: boolean; count: number }>>(
      `/likes/batch-status?targetType=${targetType}&targetIds=${targetIds.join(",")}`,
    );
  },

  async getMyLiked(
    targetType: string,
    page = 1,
    limit = 20,
  ): Promise<{ items: any[]; total: number }> {
    return apiFetch<{ items: any[]; total: number }>(
      `/likes/my?targetType=${targetType}&page=${page}&limit=${limit}`,
    );
  },
};

// ─── Comments API ───────────────────────────────────────────

export interface CommentItem {
  id: string;
  content: string;
  createdAt: string;
  user: { id: string; nickname: string | null; avatarUrl: string | null };
  likeCount: number;
  liked: boolean;
}

export const comments = {
  async list(
    characterId: string,
    cursor?: string,
    limit = 20,
  ): Promise<{ items: CommentItem[]; nextCursor: string | null }> {
    const query = new URLSearchParams({ characterId, limit: String(limit) });
    if (cursor) query.set("cursor", cursor);
    return apiFetch<{ items: CommentItem[]; nextCursor: string | null }>(
      `/comments?${query.toString()}`,
    );
  },

  async create(characterId: string, content: string): Promise<CommentItem> {
    return apiFetch<CommentItem>("/comments", {
      method: "POST",
      body: JSON.stringify({ characterId, content }),
    });
  },

  async remove(commentId: string): Promise<void> {
    return apiFetch(`/comments/${commentId}`, { method: "DELETE" });
  },

  async getCount(characterId: string): Promise<{ count: number }> {
    return apiFetch<{ count: number }>(`/comments/count?characterId=${characterId}`);
  },

  // ─── Полиморфные варианты (targetType: "character" | "short") ───

  async listFor(
    targetType: "character" | "short",
    targetId: string,
    cursor?: string,
    limit = 20,
  ): Promise<{ items: CommentItem[]; nextCursor: string | null }> {
    const query = new URLSearchParams({ targetType, targetId, limit: String(limit) });
    if (cursor) query.set("cursor", cursor);
    return apiFetch<{ items: CommentItem[]; nextCursor: string | null }>(
      `/comments?${query.toString()}`,
    );
  },

  async createFor(
    targetType: "character" | "short",
    targetId: string,
    content: string,
  ): Promise<CommentItem> {
    return apiFetch<CommentItem>("/comments", {
      method: "POST",
      body: JSON.stringify({ targetType, targetId, content }),
    });
  },

  async getCountFor(targetType: "character" | "short", targetId: string): Promise<{ count: number }> {
    const query = new URLSearchParams({ targetType, targetId });
    return apiFetch<{ count: number }>(`/comments/count?${query.toString()}`);
  },
};

// ─── Reports (жалобы на персонажей) ──────────────────────────

export const reports = {
  /**
   * Отправляет жалобу (POST /reports). Требует авторизации.
   * Цель: персонаж (characterId) либо полиморфная (targetType/targetId — short | image).
   */
  async create(data: {
    characterId?: string;
    targetType?: "character" | "short" | "image";
    targetId?: string;
    reasons: string[];
    details?: string;
  }): Promise<{ id: string }> {
    return apiFetch<{ id: string }>("/reports", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
};

// ─── Telegram API ─────────────────────────────────────────────

/** Личный Telegram-бот пользователя. */
export interface TelegramBotInfo {
  id: string;
  username: string;
  mode: string;
  /** active | error | disabled */
  status: string;
  lastError: string | null;
  character: { id: string; name: string; avatarUrl: string | null };
  /** Telegram-аккаунт владельца привязан к боту. */
  linked: boolean;
  createdAt: string;
}

/** Режим бота: личный (владелец) или для клиентов. */
export type TelegramBotMode = "PERSONAL" | "RESELLER";

/** Лимиты бота для клиентов; null — без ограничения. */
export interface TelegramBotLimits {
  messagesPerDay: number | null;
  messagesPerUser: number | null;
  mediaPerDay: number | null;
  mediaPerUser: number | null;
  keepBalance: number;
}

/** Статистика бота для клиентов по дням (UTC), без переписки. */
export interface TelegramBotStats {
  totalUsers: number;
  days: { date: string; newUsers: number; activeUsers: number; messages: number; media: number; credits: number }[];
  totals: { messages: number; media: number; credits: number };
  limits: TelegramBotLimits;
}

/** Клиент бота (без переписки). */
export interface TelegramBotClient {
  id: string;
  username: string | null;
  firstName: string | null;
  createdAt: string;
  blockedAt: string | null;
  lastMessageAt: string | null;
  messages: number;
  credits: number;
}

/** Тариф доступа к боту для клиентов (Telegram Stars). */
export interface TelegramBotPlan {
  id: string;
  title: string;
  priceStars: number;
  periodDays: number;
  active: boolean;
}

/** Платёж клиента бота в Stars. */
export interface TelegramStarsPayment {
  id: string;
  tgUserId: string;
  amount: number;
  periodDays: number;
  isRecurring: boolean;
  /** paid | refunded */
  status: string;
  createdAt: string;
  refundedAt: string | null;
}

/** Оплата Stars в боте: настройки, тарифы, последние платежи. */
export interface TelegramStarsOverview {
  enabled: boolean;
  termsText: string | null;
  supportText: string | null;
  plans: TelegramBotPlan[];
  payments: TelegramStarsPayment[];
  activeSubscribers: number;
  revenueStars: number;
}

/** Диагностика бота: webhook глазами Telegram и последние входящие обновления. */
export interface TelegramBotDiagnostics {
  pollingMode: boolean;
  expectedWebhookUrl: string | null;
  webhook: { url: string; pendingUpdateCount: number; lastErrorMessage: string | null; lastErrorAt: string | null } | null;
  webhookError: string | null;
  updates: {
    updateId: string;
    status: string;
    attempts: number;
    lastError: string | null;
    createdAt: string;
    processedAt: string | null;
  }[];
}

export const telegram = {
  /** Мои боты (GET /telegram/bots). */
  async listBots(): Promise<TelegramBotInfo[]> {
    return apiFetch(`/telegram/bots`);
  },

  /** Подключить бота по токену @BotFather (POST /telegram/bots). */
  async connectBot(token: string, characterId: string, mode: TelegramBotMode = "PERSONAL"): Promise<TelegramBotInfo> {
    return apiFetch(`/telegram/bots`, { method: "POST", body: JSON.stringify({ token, characterId, mode }) });
  },

  /** Статистика бота для клиентов (GET /telegram/bots/:id/stats). */
  async stats(botId: string, days = 30): Promise<TelegramBotStats> {
    return apiFetch(`/telegram/bots/${botId}/stats?days=${days}`);
  },

  /** Клиенты бота (GET /telegram/bots/:id/users). */
  async clients(botId: string, page = 1): Promise<{ total: number; items: TelegramBotClient[] }> {
    return apiFetch(`/telegram/bots/${botId}/users?page=${page}`);
  },

  /** Удалить данные клиента (DELETE /telegram/bots/:id/users/:userId). */
  async deleteClient(botId: string, userId: string): Promise<void> {
    return apiFetch(`/telegram/bots/${botId}/users/${userId}`, { method: "DELETE" });
  },

  /** Инициативные сообщения клиентам бота (GET /telegram/bots/:id/proactive). */
  async getProactive(botId: string): Promise<ProactiveOverride> {
    return apiFetch(`/telegram/bots/${botId}/proactive`);
  },

  /** Изменить переопределение (PUT /telegram/bots/:id/proactive). */
  async setProactive(botId: string, body: ProactiveOverride): Promise<ProactiveOverride> {
    return apiFetch(`/telegram/bots/${botId}/proactive`, { method: "PUT", body: JSON.stringify(body) });
  },

  /** Оплата Stars: настройки, тарифы, платежи (GET /telegram/bots/:id/stars). */
  async starsOverview(botId: string): Promise<TelegramStarsOverview> {
    return apiFetch(`/telegram/bots/${botId}/stars`);
  },

  /** Включить/выключить Stars, тексты /terms и /support (PUT /telegram/bots/:id/stars). */
  async starsSettings(
    botId: string,
    body: { enabled?: boolean; termsText?: string | null; supportText?: string | null },
  ): Promise<TelegramStarsOverview> {
    return apiFetch(`/telegram/bots/${botId}/stars`, { method: "PUT", body: JSON.stringify(body) });
  },

  /** Добавить тариф (POST /telegram/bots/:id/stars/plans). */
  async createPlan(botId: string, plan: { title: string; priceStars: number; periodDays: number }): Promise<TelegramBotPlan> {
    return apiFetch(`/telegram/bots/${botId}/stars/plans`, { method: "POST", body: JSON.stringify(plan) });
  },

  /** Снять тариф с продажи (DELETE /telegram/bots/:id/stars/plans/:planId). */
  async archivePlan(botId: string, planId: string): Promise<void> {
    return apiFetch(`/telegram/bots/${botId}/stars/plans/${planId}`, { method: "DELETE" });
  },

  /** Вернуть платёж (POST /telegram/bots/:id/stars/payments/:paymentId/refund). */
  async refundPayment(botId: string, paymentId: string): Promise<TelegramStarsPayment> {
    return apiFetch(`/telegram/bots/${botId}/stars/payments/${paymentId}/refund`, { method: "POST" });
  },

  /** Изменить лимиты бота (PUT /telegram/bots/:id/limits). */
  async setLimits(botId: string, limits: Partial<TelegramBotLimits>): Promise<TelegramBotLimits> {
    return apiFetch(`/telegram/bots/${botId}/limits`, { method: "PUT", body: JSON.stringify(limits) });
  },

  /** Сменить персонажа бота (PATCH /telegram/bots/:id). */
  async setCharacter(botId: string, characterId: string): Promise<TelegramBotInfo> {
    return apiFetch(`/telegram/bots/${botId}`, { method: "PATCH", body: JSON.stringify({ characterId }) });
  },

  /** Заново настроить webhook и команды (POST /telegram/bots/:id/reconfigure). */
  async reconfigure(botId: string): Promise<TelegramBotInfo> {
    return apiFetch(`/telegram/bots/${botId}/reconfigure`, { method: "POST" });
  },

  /** Одноразовая ссылка привязки Telegram-аккаунта (POST /telegram/bots/:id/link). */
  async createLink(botId: string): Promise<{ url: string; expiresAt: string }> {
    return apiFetch(`/telegram/bots/${botId}/link`, { method: "POST" });
  },

  /** Диагностика бота (GET /telegram/bots/:id/diagnostics). */
  async diagnostics(botId: string): Promise<TelegramBotDiagnostics> {
    return apiFetch(`/telegram/bots/${botId}/diagnostics`);
  },

  /** Отключить бота (DELETE /telegram/bots/:id). */
  async disconnect(botId: string): Promise<void> {
    return apiFetch(`/telegram/bots/${botId}`, { method: "DELETE" });
  },
};

// ─── Billing API ──────────────────────────────────────────────

/** Баланс кредитов. available = balance − reserved (резерв под идущие операции). */
export interface WalletSummary {
  balance: number;
  reserved: number;
  available: number;
  /** true — при нехватке кредитов операции блокируются (402 INSUFFICIENT_CREDITS). */
  enforced: boolean;
}

/** Запись журнала кошелька. */
export interface LedgerEntry {
  id: string;
  type: "bonus" | "topup" | "adjust" | "reserve" | "capture" | "release" | "refund" | "expire";
  balanceDelta: number;
  reservedDelta: number;
  balanceAfter: number;
  reservedAfter: number;
  reason: string | null;
  aiJobId: string | null;
  actorUserId: string | null;
  reservationKey: string | null;
  createdAt: string;
}

/** Цены операций в кредитах (см. apps/api/src/billing/pricing.ts). */
export interface PriceItems {
  chat_message: number;
  chat_greeting: number;
  stt_message: number;
  tts_per_1k_chars: number;
  image: number;
  image_hires_extra: number;
  video: number;
  image_models: Record<string, number>;
  video_models: Record<string, number>;
}

/** Событие окна: баланс мог измениться — TopNav перечитывает кошелёк. */
export const WALLET_CHANGED_EVENT = "wallet:changed";

/** Сообщает интерфейсу, что баланс мог измениться (после сообщения, генерации и т.п.). */
export function notifyWalletChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(WALLET_CHANGED_EVENT));
}

export const billing = {
  /** Баланс текущего пользователя (GET /billing/wallet). */
  async getWallet(): Promise<WalletSummary> {
    return apiFetch(`/billing/wallet`);
  },

  /** Журнал операций (GET /billing/ledger). */
  async getLedger(cursor?: string): Promise<{ items: LedgerEntry[]; nextCursor: string | null }> {
    const q = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return apiFetch(`/billing/ledger${q}`);
  },

  /** Действующие цены и стартовый бонус (GET /billing/prices, доступно и гостю). */
  async getPrices(): Promise<{ version: number; items: PriceItems; welcomeBonus: number }> {
    return apiFetch(`/billing/prices`);
  },
};

// ─── SSE streaming helper ────────────────────────────────────

/**
 * Идемпотентный ключ сообщения: сервер не создаёт дубль, если запрос с тем же
 * ключом придёт повторно (ретрай сети, двойная отправка).
 */
export function newClientMessageId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Отправляет текстовое сообщение и стримит AI-ответ (POST /chats/:chatId/messages).
 *
 * Поток содержит дельты AI-ответа в формате SSE.
 * AbortController позволяет прервать стрим (например, при закрытии страницы).
 *
 * @param {string} chatId - ID чата
 * @param {string} content - Текст сообщения пользователя
 * @param {(text: string) => void} onDelta - Коллбэк для каждого чанка AI-ответа
 * @param {() => void} onDone - Коллбэк при завершении стрима
 * @param {(err: string, code?: number) => void} onError - Коллбэк при ошибке
 * @returns {AbortController} Контроллер для отмены (controller.abort())
 */
export function streamMessage(
  chatId: string,
  content: string,
  onDelta: (text: string) => void,
  onDone: () => void,
  onError: (err: string, code?: number, body?: any) => void,
  clientMessageId: string = newClientMessageId(),
): AbortController {
  const controller = new AbortController();
  const tokens = getTokens();

  fetch(`${API_BASE}/chats/${chatId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : {}),
    },
    body: JSON.stringify({ content, clientMessageId }),
    signal: controller.signal,
  })
    .then(async (res) => {
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({ error: "Request failed" }));
        onError(err.error || err.message || res.statusText, res.status, err);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const text = decoder.decode(value, { stream: true });
        const lines = text.split("\n");
        for (const line of lines) {
          if (line === "data: [DONE]") {
            onDone();
            return;
          }
          if (line.startsWith("data: ")) {
            try {
              const parsed = JSON.parse(line.slice(6));
              if (parsed.content) onDelta(parsed.content);
              if (parsed.media) {
                // Фото/видео по просьбе пользователя: чат подхватит прогресс генерации.
                window.dispatchEvent(new CustomEvent(CHAT_MEDIA_EVENT, { detail: { chatId, ...parsed.media } }));
              }
              if (parsed.error) onError(parsed.error);
              if (parsed.done) onDone();
            } catch {
              // ignore malformed SSE lines
            }
          }
        }
      }
      onDone();
    })
    .catch((err) => {
      if (err.name !== "AbortError") {
        onError(err.message);
      }
    })
    // Ответ мог списать кредиты — обновляем баланс в хедере.
    .finally(notifyWalletChanged);

  return controller;
}

/**
 * Запрашивает первое приветствие персонажа для пустого чата (POST /chats/:chatId/greeting).
 *
 * Персонаж пишет первым — стримит приветствие «в образе». Сохраняется только
 * ответ ассистента (на бэке). `lang` задаёт язык приветствия.
 *
 * @param {string} chatId - ID чата
 * @param {"en" | "ru" | "de" | "fr"} lang - язык приветствия
 * @returns {AbortController} Контроллер для отмены
 */
export function streamGreeting(
  chatId: string,
  lang: "en" | "ru" | "de" | "fr",
  onDelta: (text: string) => void,
  onDone: () => void,
  onError: (err: string, code?: number, body?: any) => void,
): AbortController {
  const controller = new AbortController();
  const tokens = getTokens();

  fetch(`${API_BASE}/chats/${chatId}/greeting`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : {}),
    },
    body: JSON.stringify({ lang }),
    signal: controller.signal,
  })
    .then(async (res) => {
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({ error: "Request failed" }));
        onError(err.error || err.message || res.statusText, res.status, err);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const text = decoder.decode(value, { stream: true });
        const lines = text.split("\n");
        for (const line of lines) {
          if (line === "data: [DONE]") {
            onDone();
            return;
          }
          if (line.startsWith("data: ")) {
            try {
              const parsed = JSON.parse(line.slice(6));
              if (parsed.content) onDelta(parsed.content);
              if (parsed.error) onError(parsed.error);
              if (parsed.done) onDone();
            } catch {
              // ignore malformed SSE lines
            }
          }
        }
      }
      onDone();
    })
    .catch((err) => {
      if (err.name !== "AbortError") {
        onError(err.message);
      }
    })
    // Ответ мог списать кредиты — обновляем баланс в хедере.
    .finally(notifyWalletChanged);

  return controller;
}

/**
 * Перегенерирует AI-ответ для существующего сообщения (POST /chats/:chatId/messages/:messageId/regenerate).
 *
 * Удаляет старые сообщения начиная с messageId и стримит новый AI-ответ.
 * Используется кнопкой "Regenerate" в интерфейсе чата.
 *
 * @param {string} chatId - ID чата
 * @param {string} messageId - ID AI-сообщения для перегенерации
 * @param {(text: string) => void} onDelta - Коллбэк для каждого чанка
 * @param {() => void} onDone - Коллбэк при завершении
 * @param {(err: string, code?: number) => void} onError - Коллбэк при ошибке
 * @returns {AbortController} Контроллер для отмены
 */
export function streamRegenerate(
  chatId: string,
  messageId: string,
  onDelta: (text: string) => void,
  onDone: () => void,
  onError: (err: string, code?: number, body?: any) => void,
): AbortController {
  const controller = new AbortController();
  const tokens = getTokens();

  fetch(`${API_BASE}/chats/${chatId}/messages/${messageId}/regenerate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : {}),
    },
    signal: controller.signal,
  })
    .then(async (res) => {
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({ error: "Request failed" }));
        onError(err.error || err.message || res.statusText, res.status, err);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const text = decoder.decode(value, { stream: true });
        const lines = text.split("\n");
        for (const line of lines) {
          if (line === "data: [DONE]") {
            onDone();
            return;
          }
          if (line.startsWith("data: ")) {
            try {
              const parsed = JSON.parse(line.slice(6));
              if (parsed.content) onDelta(parsed.content);
              if (parsed.error) onError(parsed.error);
              if (parsed.done) onDone();
            } catch {
              // ignore malformed SSE lines
            }
          }
        }
      }
      onDone();
    })
    .catch((err) => {
      if (err.name !== "AbortError") {
        onError(err.message);
      }
    })
    // Ответ мог списать кредиты — обновляем баланс в хедере.
    .finally(notifyWalletChanged);

  return controller;
}

// ─── Voice message helpers ──────────────────────────────────

/**
 * Отправляет голосовое сообщение и стримит AI-ответ (POST /chats/:chatId/voice).
 *
 * SSE-поток содержит два типа событий:
 * - `{"transcription":"..."}` — транскрипция голоса (STT-результат, приходит первым)
 * - `{"content":"..."}` — дельты AI-ответа (после транскрипции)
 *
 * Аудио отправляется как multipart/form-data (поле "audio", filename "recording.webm").
 *
 * @param {string} chatId - ID чата
 * @param {Blob} audioBlob - Аудиофайл (WebM формат)
 * @param {(text: string) => void} onTranscription - Коллбэк с текстом транскрипции
 * @param {(text: string) => void} onDelta - Коллбэк для каждого чанка AI-ответа
 * @param {() => void} onDone - Коллбэк при завершении
 * @param {(err: string, code?: number) => void} onError - Коллбэк при ошибке
 * @returns {AbortController} Контроллер для отмены
 */
export function streamVoiceMessage(
  chatId: string,
  audioBlob: Blob,
  onTranscription: (text: string) => void,
  onDelta: (text: string) => void,
  onDone: () => void,
  onError: (err: string, code?: number, body?: any) => void,
  language?: string,
  clientMessageId: string = newClientMessageId(),
): AbortController {
  const controller = new AbortController();
  const tokens = getTokens();

  const formData = new FormData();
  // Расширение должно совпадать с форматом: Safari пишет mp4, а не webm.
  formData.append("audio", audioBlob, audioBlob.type.includes("mp4") ? "recording.mp4" : "recording.webm");
  if (language) formData.append("language", language);
  formData.append("clientMessageId", clientMessageId);

  fetch(`${API_BASE}/chats/${chatId}/voice`, {
    method: "POST",
    headers: {
      ...(tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : {}),
      // Content-Type не устанавливаем — браузер сам добавит boundary для multipart
    },
    body: formData,
    signal: controller.signal,
  })
    .then(async (res) => {
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({ error: "Voice request failed" }));
        onError(err.error || err.message || res.statusText, res.status, err);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const text = decoder.decode(value, { stream: true });
        const lines = text.split("\n");
        for (const line of lines) {
          if (line === "data: [DONE]") {
            onDone();
            return;
          }
          if (line.startsWith("data: ")) {
            try {
              const parsed = JSON.parse(line.slice(6));
              if (parsed.transcription) onTranscription(parsed.transcription);
              if (parsed.content) onDelta(parsed.content);
              if (parsed.media) {
                // Фото/видео по просьбе пользователя: чат подхватит прогресс генерации.
                window.dispatchEvent(new CustomEvent(CHAT_MEDIA_EVENT, { detail: { chatId, ...parsed.media } }));
              }
              if (parsed.error) onError(parsed.error);
              if (parsed.done) onDone();
            } catch {
              // ignore malformed SSE lines
            }
          }
        }
      }
      onDone();
    })
    .catch((err) => {
      if (err.name !== "AbortError") {
        onError(err.message);
      }
    })
    // Ответ мог списать кредиты — обновляем баланс в хедере.
    .finally(notifyWalletChanged);

  return controller;
}

/**
 * Запрашивает TTS для существующего сообщения (POST /chats/:chatId/messages/:messageId/tts).
 *
 * Возвращает ArrayBuffer с аудиоданными.
 * Если TTS уже был сгенерирован (Message.mediaUrl exists) — API возвращает его сразу.
 * Иначе — ставит задание в BullMQ и возвращает аудио после синтеза.
 *
 * @param {string} chatId - ID чата
 * @param {string} messageId - ID сообщения
 * @returns {Promise<ArrayBuffer>} Аудиоданные (MP3)
 * @throws {Error} При ошибке TTS
 */
export async function fetchTTS(
  chatId: string,
  messageId: string,
): Promise<ArrayBuffer> {
  const tokens = getTokens();
  const res = await fetch(`${API_BASE}/chats/${chatId}/messages/${messageId}/tts`, {
    method: "POST",
    headers: {
      ...(tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : {}),
    },
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: "TTS failed" }));
    // ApiError сохраняет статус и тело: 402 INSUFFICIENT_CREDITS показывает попап кредитов.
    throw new ApiError(res.status, err.error || "TTS failed", err);
  }

  const audio = await res.arrayBuffer();
  notifyWalletChanged();
  return audio;
}

// ─── Generation API ─────────────────────────────────────────────────────────

export async function createImageJob(data: {
  prompt: string;
  model?: string;
  negativePrompt?: string;
  aspectRatio?: string;
  provider?: string;
  generationStyle?: string;
  count?: number;
  initImageUrl?: string;
  characterId?: string;
  seed?: number;
  contentMode?: "nsfw" | "sfw";
  denoise?: number;
  /** Движок img2img: "sdxl" (чекпоинт персонажа) | "kontext" (Flux Kontext). */
  engine?: "sdxl" | "kontext";
  /** Hires-fix (апскейл + img2img-проход в большем разрешении) — только для аватара на /create. */
  hiresFix?: boolean;
}) {
  return apiFetch<{ jobId: string; jobIds: string[]; status: string }>("/generation/image", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

/** Загружает пользовательское медиа (image/video) в S3, возвращает ключ. */
export async function uploadMedia(file: File): Promise<{ key: string }> {
  const accessToken = (typeof window !== "undefined") ? localStorage.getItem("accessToken") : null;
  const formData = new FormData();
  formData.append("file", file);
  const res = await fetch(`${API_BASE}/media/upload`, {
    method: "POST",
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.message || res.statusText, body);
  }
  return res.json();
}

export async function getJobStatus(jobId: string) {
  return apiFetch<{
    jobId: string;
    status: string;
    // meta.model — фактический чекпоинт (для Civitai это AIR), нужен чтобы
    // зафиксировать чекпоинт аватара и переиспользовать его в чате/генерации.
    output: { url?: string; meta?: { model?: string; seed?: number } } | null;
    input: { prompt?: string; originalPrompt?: string; model?: string } | null;
    error: string | null;
    createdAt: string;
  }>(`/generation/jobs/${jobId}`);
}

export async function saveImageMessage(
  chatId: string,
  mediaUrl: string,
  poseName: string,
): Promise<Message> {
  return apiFetch<Message>(`/chats/${chatId}/image-message`, {
    method: "POST",
    body: JSON.stringify({
      content: `Generated image: ${poseName}`,
      mediaUrl,
      metadata: { poseName, type: "generated-image" },
    }),
  });
}

export async function getImageStyles() {
  return apiFetch<{ id: string; name: string; description: string; provider?: string }[]>(
    "/generation/image/styles",
  );
}

/** Гендеры, разрешённые админом (ENABLED_GENDERS). Female присутствует всегда. */
export async function getEnabledGenders() {
  return apiFetch<string[]>("/generation/genders");
}

/**
 * Спецификация генерации — выбранные опции вместо готового промпта; промпт
 * собирает сервер (apps/api/src/generation/prompt). Опции из БД — slug или
 * название, значения фиксированных списков — их названия.
 */
export interface GenerationSpec {
  preset?: "studio" | "chat";
  model?: string;
  aspectRatio?: string;
  count?: number;
  contentMode?: "nsfw" | "sfw";
  characterId?: string;
  character?: {
    style?: string;
    gender?: string;
    age?: number | string;
    humanRace?: string;
    fantasyRace?: string;
    eyeColor?: string;
    eyeFeatures?: string[];
    faceFeatures?: string[];
    hairColor?: string;
    hairLength?: string;
    hairStyle?: string;
    bodyType?: string;
    breastSize?: string;
    buttSize?: string;
    height?: string;
  };
  appearance?: { outfits?: string[]; outfitDetails?: string[]; condition?: string[] };
  pose?: { facialExpressions?: string[]; poses?: string[] };
  scene?: {
    locations?: string[];
    timeOfDay?: string[];
    weather?: string[];
    particles?: string[];
    environmentEffects?: string[];
    props?: string;
  };
  camera?: { framing?: string[]; cameraAngle?: string[]; lens?: string[]; lighting?: string[] };
  userText?: string;
  negativeTerms?: string[];
  video?: {
    mode?: "scratch" | "img2vid" | "continue";
    initImageKey?: string;
    initVideoKey?: string;
    quality?: "fast" | "quality";
  };
}

/** Генерация изображений по спецификации (промпт собирает сервер). */
export async function createImageJobFromSpec(spec: GenerationSpec) {
  return apiFetch<{ jobId: string; jobIds: string[]; status: string }>("/generation/image", {
    method: "POST",
    body: JSON.stringify({ spec }),
  });
}

/** Генерация видео по спецификации (промпт собирает сервер). */
export async function createVideoJobFromSpec(spec: GenerationSpec) {
  return apiFetch<{ jobId: string; jobIds: string[]; status: string }>("/generation/video", {
    method: "POST",
    body: JSON.stringify({ spec }),
  });
}

/**
 * Фото персонажа в чате (POST /chats/:id/photo): промпт собирает сервер,
 * медиасообщение сервер добавит в диалог сам по завершении генерации.
 */
export async function requestChatPhoto(
  chatId: string,
  pose: string,
  contentMode?: "nsfw" | "sfw",
  kind: "image" | "video" = "image",
): Promise<{ jobId: string; kind: "image" | "video" }> {
  return apiFetch(`/chats/${chatId}/photo`, {
    method: "POST",
    body: JSON.stringify({ pose, contentMode, kind }),
  });
}

/**
 * Перегенерация фото/видео из ленты чата (POST /chats/:id/messages/:msgId/media-regenerate):
 * та же спецификация, новый кадр; новое сообщение сервер добавит сам.
 */
export async function regenerateChatMedia(
  chatId: string,
  messageId: string,
  contentMode?: "nsfw" | "sfw",
): Promise<{ jobId: string; kind: "image" | "video" }> {
  return apiFetch(`/chats/${chatId}/messages/${messageId}/media-regenerate`, {
    method: "POST",
    body: JSON.stringify({ contentMode }),
  });
}

/** Подтверждение цены фото/видео, предложенного персонажем (POST /chats/:id/media/confirm). */
export async function confirmChatMedia(
  chatId: string,
  token: string,
): Promise<{ jobId: string; kind: "image" | "video" }> {
  return apiFetch(`/chats/${chatId}/media/confirm`, {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

/** Событие чата в реальном времени (GET /chats/:id/events). */
export interface ChatRealtimeEvent {
  type: "message";
  messageId: string;
  role: string;
  messageType: string;
  /** web | telegram | system | proactive */
  source: string;
}

/**
 * Подписка на события чата в реальном времени (SSE): новые сообщения из Telegram,
 * готовые фото/видео, ответы персонажа. Переподключается при обрыве (через 3 с),
 * при 401 обновляет токен.
 *
 * @returns функция отписки
 */
export function subscribeChatEvents(chatId: string, onEvent: (event: ChatRealtimeEvent) => void): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = async () => {
    if (stopped) return;
    controller = new AbortController();
    try {
      let token = getTokens()?.accessToken;
      let res = await fetch(`${API_BASE}/chats/${chatId}/events`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: controller.signal,
      });
      if (res.status === 401) {
        token = (await refreshAccessToken()) ?? undefined;
        if (token) {
          res = await fetch(`${API_BASE}/chats/${chatId}/events`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: controller.signal,
          });
        }
      }
      if (!res.ok || !res.body) throw new Error(`events ${res.status}`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          try {
            onEvent(JSON.parse(line.slice(6)) as ChatRealtimeEvent);
          } catch {
            // некорректная строка — пропускаем
          }
        }
      }
    } catch {
      // обрыв/ошибка — переподключимся ниже
    }
    if (!stopped) retryTimer = setTimeout(connect, 3000);
  };

  void connect();
  return () => {
    stopped = true;
    if (retryTimer) clearTimeout(retryTimer);
    controller?.abort();
  };
}

/** Событие окна: в SSE-ответе чата пришло событие медиа (фото/видео по просьбе). */
export const CHAT_MEDIA_EVENT = "chat:media";

/** Событие медиа из SSE-ответа чата. */
export interface ChatMediaEventDetail {
  chatId: string;
  status: "pending" | "confirm" | "rejected";
  kind: "image" | "video";
  jobId?: string;
  token?: string;
  price?: number;
  error?: Record<string, unknown>;
}

export async function createVideoJob(data: {
  prompt: string;
  model?: string;
  negativePrompt?: string;
  aspectRatio?: string;
  provider?: string;
  mode?: string;
  initImageKey?: string;
  initVideoKey?: string;
  count?: number;
  seed?: number;
  contentMode?: "nsfw" | "sfw";
}) {
  return apiFetch<{ jobId: string; jobIds: string[]; status: string }>("/generation/video", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function getVideoStyles() {
  return apiFetch<{ id: string; name: string; description: string; provider?: string }[]>(
    "/generation/video/styles",
  );
}

export async function getGenerationHistory(type?: string) {
  const query = type ? `?type=${type}` : "";
  return apiFetch<
    {
      jobId: string;
      type: string;
      output: { url?: string } | null;
      input: { prompt?: string; originalPrompt?: string; model?: string } | null;
      createdAt: string;
      character?: GalleryCharacter | null;
    }[]
  >(`/generation/history${query}`);
}

export async function deleteGenerationJob(jobId: string) {
  return apiFetch<{ deleted: boolean }>(`/generation/jobs/${jobId}`, {
    method: "DELETE",
  });
}

/** Персонаж, с которым сгенерировано медиа (кнопки «Написать»/«Сгенерировать»). */
export interface GalleryCharacter {
  id: string;
  name: string;
  avatarUrl: string | null;
  age: string | null;
  description: string;
  tags: string[];
}

export interface GalleryItem {
  jobId: string;
  type: string;
  output: { url?: string } | null;
  input: { prompt?: string; model?: string; aspectRatio?: string } | null;
  createdAt: string;
  user: { id: string; nickname: string | null; avatarUrl: string | null } | null;
  character?: GalleryCharacter | null;
}

/**
 * Скачивает медиа задания через API: без Premium на изображение накладывается
 * водяной знак (правый нижний угол), с Premium — оригинал.
 */
export async function downloadJob(jobId: string): Promise<void> {
  const accessToken = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
  const res = await fetch(`${API_BASE}/generation/jobs/${encodeURIComponent(jobId)}/download`, {
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
  });
  if (!res.ok) throw new ApiError(res.status, res.statusText, {});
  const blob = await res.blob();
  const disposition = res.headers.get("content-disposition") || "";
  const name = /filename="?([^";]+)"?/i.exec(disposition)?.[1] || `virtflirt-${jobId.slice(0, 8)}`;
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

export async function getPublicGallery(params?: {
  type?: string;
  sortBy?: string;
  page?: number;
  limit?: number;
  userId?: string;
  gender?: string;
  style?: string;
  /** Ключи тегов галереи (см. galleryTag.* в i18n): ИЛИ внутри группы, И между группами (на сервере). */
  tags?: string[];
  /** nextCursor из предыдущего ответа — следующая страница без повторов. */
  cursor?: string | null;
}): Promise<{ items: GalleryItem[]; total: number; nextCursor?: string | null }> {
  const query = new URLSearchParams();
  if (params?.type) query.set("type", params.type);
  if (params?.sortBy) query.set("sortBy", params.sortBy);
  if (params?.cursor) query.set("cursor", params.cursor);
  else if (params?.page) query.set("page", String(params.page));
  if (params?.limit) query.set("limit", String(params.limit));
  if (params?.userId) query.set("userId", params.userId);
  if (params?.gender) query.set("gender", params.gender);
  if (params?.style) query.set("style", params.style);
  if (params?.tags?.length) query.set("tags", params.tags.join(","));
  query.set("mode", getClientContentMode());
  const qs = query.toString();
  return apiFetch<{ items: GalleryItem[]; total: number; nextCursor?: string | null }>(`/generation/gallery${qs ? `?${qs}` : ""}`);
}

export async function getPublicShorts(params?: {
  sortBy?: string;
  page?: number;
  limit?: number;
}): Promise<{ items: GalleryItem[]; total: number }> {
  const query = new URLSearchParams({ type: "video" });
  if (params?.sortBy) query.set("sortBy", params.sortBy);
  if (params?.page) query.set("page", String(params.page));
  if (params?.limit) query.set("limit", String(params.limit));
  query.set("mode", getClientContentMode());
  return apiFetch<{ items: GalleryItem[]; total: number }>(`/generation/gallery?${query.toString()}`);
}

export async function getGalleryTags(): Promise<{ tag: string; group: string; count: number }[]> {
  return apiFetch<{ tag: string; group: string; count: number }[]>("/generation/gallery/tags");
}

export async function getPublicGalleryItem(jobId: string): Promise<GalleryItem> {
  return apiFetch<GalleryItem>(`/generation/public/${jobId}`);
}

export interface UserLimitsResponse {
  subscription: string;
  limits: {
    characters: { used: number; limit: number | null };
    chatSessions: { used: number; limit: number | null };
    imageGenerations: { used: number; limit: number | null };
    videoGenerations: { used: number; limit: number | null };
  };
}

export async function getUserLimits(): Promise<UserLimitsResponse> {
  return apiFetch<UserLimitsResponse>("/users/me/limits");
}

// ─── Платежи сайта ────────────────────────────────────────────

export type PaymentProviderId = "coingate" | "upgate" | "nowpayments";
export type PaymentStatus =
  | "created"
  | "pending"
  | "paid"
  | "refunded"
  | "partially_refunded"
  | "charged_back"
  | "failed"
  | "expired"
  | "canceled";

export interface BillingProduct {
  id: string;
  kind: "credits" | "premium";
  /** Код продукта из готового набора; у созданных вручную null. */
  code?: string | null;
  title: string;
  priceMinor: number;
  currency: string;
  /** Кредитов в одной порции. */
  credits: number;
  /** Порций за срок: 12 у годового тарифа, по одной раз в 30 дней. */
  creditGrants?: number;
  periodDays: number | null;
  /** Выбран заранее на витрине (отмечается в админке, один на тип). */
  isDefault: boolean;
}

export interface PaymentSummary {
  id: string;
  provider: PaymentProviderId;
  productKind: "credits" | "premium";
  productTitle: string;
  amountMinor: number;
  currency: string;
  credits: number;
  periodDays: number | null;
  status: PaymentStatus;
  refundedMinor: number;
  paidAt: string | null;
  createdAt: string;
}

export interface OwnSubscription {
  subscription: { status: string; expiresAt: string; autoRenew: boolean; provider: PaymentProviderId; productId: string | null } | null;
  paymentsBlocked: boolean;
}

export const payments = {
  /** Продукты и доступные способы оплаты (GET /payments/catalog). */
  async getCatalog(): Promise<{ products: BillingProduct[]; providers: PaymentProviderId[] }> {
    return apiFetch(`/payments/catalog`);
  },

  /** Создаёт оплату и возвращает ссылку провайдера (POST /payments/checkout). */
  async checkout(
    productId: string,
    provider: PaymentProviderId,
    consents: { authorizeRecurring?: boolean } = {},
  ): Promise<{ paymentId: string; redirectUrl: string }> {
    // Вызывается только после отмеченных галочек: Terms/Billing и просьба о раннем начале услуги.
    return apiFetch(`/payments/checkout`, {
      method: "POST",
      body: JSON.stringify({
        productId, provider, acceptTerms: true, requestEarlyPerformance: true,
        ...(consents.authorizeRecurring ? { authorizeRecurring: true } : {}),
      }),
    });
  },

  /** История платежей (GET /payments). */
  async list(): Promise<PaymentSummary[]> {
    return apiFetch(`/payments`);
  },

  /** Статус платежа (GET /payments/:id). */
  async get(id: string): Promise<PaymentSummary> {
    return apiFetch(`/payments/${encodeURIComponent(id)}`);
  },

  /** Premium текущего пользователя (GET /payments/subscription). */
  async getSubscription(): Promise<OwnSubscription> {
    return apiFetch(`/payments/subscription`);
  },

  /** Отключает автопродление (POST /payments/subscription/cancel). */
  async cancelAutoRenew(): Promise<{ autoRenew: boolean }> {
    return apiFetch(`/payments/subscription/cancel`, { method: "POST" });
  },
};

export interface AdminPaymentProvider {
  provider: PaymentProviderId;
  enabled: boolean;
  mode: "sandbox" | "live";
  settings: Record<string, unknown>;
  secretsUnreadable: boolean;
  secrets: Record<string, { configured: boolean; hint: string }>;
  requiredSecrets: string[];
  /** Необязательные ключи: без них провайдер работает, но без дополнительных функций */
  optionalSecrets?: string[];
  webhookUrl: string;
  /** Провайдер реально принимает оплату: включён и все ключи читаются */
  available: boolean;
}

export interface AdminProduct extends BillingProduct {
  active: boolean;
  sortOrder: number;
}

/** isDefault не передан — при изменении сервер оставляет прежнюю отметку. */
export type AdminProductInput = Omit<AdminProduct, "id" | "isDefault" | "code"> & { isDefault?: boolean };

export interface AdminPaymentTransaction {
  id: string;
  externalTransactionId: string;
  type: string;
  amountMinor: number;
  currency: string;
  creditsDelta: number;
  createdAt: string;
}

export interface AdminPayment extends PaymentSummary {
  userId: string | null;
  externalId: string | null;
  needsReview: boolean;
  reviewReason: string | null;
  user: { email: string; paymentsBlockedAt: string | null; paymentsBlockReason: string | null } | null;
  transactions?: AdminPaymentTransaction[];
}

export interface AdminPaymentFilters {
  status?: string;
  provider?: string;
  needsReview?: boolean;
  cursor?: string;
}

export const adminPayments = {
  async getProviders(): Promise<AdminPaymentProvider[]> {
    return apiFetch(`/admin/payments/providers`);
  },

  /** Секреты только на запись: пустое значение не меняет сохранённый ключ. */
  async updateProvider(
    provider: PaymentProviderId,
    data: { enabled: boolean; mode: "sandbox" | "live"; secrets: Record<string, string>; settings: Record<string, string> },
  ): Promise<AdminPaymentProvider> {
    return apiFetch(`/admin/payments/providers/${provider}`, { method: "PUT", body: JSON.stringify(data) });
  },

  async testProvider(provider: PaymentProviderId): Promise<{ ok: boolean; error?: string }> {
    return apiFetch(`/admin/payments/providers/${provider}/test`, { method: "POST" });
  },

  async getProducts(): Promise<AdminProduct[]> {
    return apiFetch(`/admin/payments/products`);
  },

  async createProduct(data: AdminProductInput): Promise<AdminProduct> {
    return apiFetch(`/admin/payments/products`, { method: "POST", body: JSON.stringify(data) });
  },

  async updateProduct(id: string, data: AdminProductInput): Promise<AdminProduct> {
    return apiFetch(`/admin/payments/products/${id}`, { method: "PUT", body: JSON.stringify(data) });
  },

  /** Создаёт готовый набор тарифов, пакетов и цен; повтор возвращает их к исходным значениям. */
  async applyTariffPreset(disableOthers: boolean): Promise<{
    created: number;
    updated: number;
    disabled: number;
    priceVersion: number;
    enforced: boolean;
  }> {
    return apiFetch(`/admin/payments/tariff-preset`, { method: "POST", body: JSON.stringify({ disableOthers }) });
  },

  /** Удаляет выключенный тариф; продаваемый сервер не удалит. */
  async deleteProduct(id: string): Promise<void> {
    await apiFetch(`/admin/payments/products/${id}`, { method: "DELETE" });
  },

  async list(filters: AdminPaymentFilters = {}): Promise<{ items: AdminPayment[]; nextCursor: string | null }> {
    const query = new URLSearchParams();
    if (filters.status) query.set("status", filters.status);
    if (filters.provider) query.set("provider", filters.provider);
    if (filters.needsReview) query.set("needsReview", "true");
    if (filters.cursor) query.set("cursor", filters.cursor);
    const suffix = query.toString();
    return apiFetch(`/admin/payments${suffix ? `?${suffix}` : ""}`);
  },

  async get(id: string): Promise<AdminPayment> {
    return apiFetch(`/admin/payments/${id}`);
  },

  async getStats(): Promise<{ provider: string; currency: string; type: string; amountMinor: number; count: number }[]> {
    return apiFetch(`/admin/payments/stats`);
  },

  async resolveReview(id: string): Promise<void> {
    await apiFetch(`/admin/payments/${id}/resolve`, { method: "POST" });
  },

  /** Sandbox NOWPayments: шлёт на наш webhook подписанное IPN с выбранным статусом. */
  async simulate(
    id: string,
    status: "finished" | "partially_paid" | "failed" | "expired",
  ): Promise<{ ok: boolean; httpStatus: number; webhookUrl: string; response: string }> {
    return apiFetch(`/admin/payments/${id}/simulate`, { method: "POST", body: JSON.stringify({ status }) });
  },

  /** Запрашивает возврат у провайдера; статус изменится, когда придёт постбэк. */
  async refund(id: string, data: { transactionId: string; amountMinor?: number; reason: string }): Promise<void> {
    await apiFetch(`/admin/payments/${id}/refund`, { method: "POST", body: JSON.stringify(data) });
  },

  async blockUser(userId: string, reason: string): Promise<void> {
    await apiFetch(`/admin/payments/users/${userId}/block`, { method: "POST", body: JSON.stringify({ reason }) });
  },

  async unblockUser(userId: string): Promise<void> {
    await apiFetch(`/admin/payments/users/${userId}/unblock`, { method: "POST" });
  },
};


// ─── Юридические функции (/legal/*) ───────────────────────────

export interface LegalConsents {
  termsVersion: string | null;
  termsAcceptedAt: string | null;
  currentTermsVersion: string;
  marketing: boolean;
  /** Действующее явное согласие на обработку чувствительных данных в AI-чате. */
  sensitive: boolean;
  sensitiveConsentAt: string | null;
  currentSensitiveVersion: string;
}

export interface WithdrawalReceipt {
  caseRef: string;
  receivedAt: string;
  contractRef: string;
  statement: string;
  emailed: boolean;
}

export interface AdminWithdrawal {
  id: string;
  caseRef: string;
  name: string;
  email: string;
  contractRef: string;
  statement: string;
  status: string;
  adminNote: string | null;
  receivedAt: string;
  user: { id: string; email: string; nickname: string | null } | null;
  payment: {
    id: string; productTitle: string; amountMinor: number; currency: string; status: string; paidAt: string | null; provider: string;
  } | null;
}

export const legal = {
  async getConsents(): Promise<LegalConsents> {
    return apiFetch(`/legal/consents`);
  },
  async updateConsents(data: { sensitive?: boolean; marketing?: boolean; acceptTerms?: true }): Promise<LegalConsents> {
    return apiFetch(`/legal/consents`, { method: "POST", body: JSON.stringify(data) });
  },
  async withdraw(data: {
    name: string; email: string; contractRef: string; statement: string; paymentId?: string; turnstileToken?: string;
  }): Promise<WithdrawalReceipt> {
    return apiFetch(`/legal/withdrawals`, { method: "POST", body: JSON.stringify(data) });
  },
  async report(data: {
    kind: "report" | "intimate_image"; contentUrl: string; reasons: string[]; details?: string; name?: string;
    email?: string; signature?: string; goodFaith?: boolean; turnstileToken?: string;
  }): Promise<{ reference: string; receivedAt: string }> {
    return apiFetch(`/legal/reports`, { method: "POST", body: JSON.stringify(data) });
  },
  async adminListWithdrawals(params: { status?: string } = {}): Promise<{ items: AdminWithdrawal[]; total: number }> {
    const qs = params.status ? `?status=${encodeURIComponent(params.status)}` : "";
    return apiFetch(`/admin/withdrawals${qs}`);
  },
  async adminUpdateWithdrawal(id: string, data: { status: string; adminNote?: string }): Promise<AdminWithdrawal> {
    return apiFetch(`/admin/withdrawals/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data) });
  },
};
