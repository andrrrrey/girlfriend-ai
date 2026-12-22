/**
 * @file env.ts
 * @description Централизованная схема переменных окружения для всех сервисов монорепозитория.
 *
 * Использует `zod` для валидации и приведения типов при старте каждого сервиса.
 * Все сервисы (api, ai, worker, migrator, web) вызывают `loadEnv()` при инициализации.
 * Если обязательная переменная отсутствует — процесс завершается с ZodError.
 *
 * Переменные с `.optional()` не обязательны для базового запуска.
 * Переменные с `.default(...)` имеют безопасные значения по умолчанию.
 */

import { z } from "zod";

/**
 * Zod-схема всех переменных окружения платформы.
 *
 * Группы:
 * - General:   ENV, порты сервисов (WEB_PORT, API_PORT, AI_PORT)
 * - Database:  DATABASE_URL (PostgreSQL), REDIS_URL (BullMQ + кеш), CLICKHOUSE_URL (аналитика)
 * - S3/MinIO:  S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY, S3_SECRET_KEY, S3_BUCKET
 * - Auth:      JWT_SECRET (обязателен!), JWT_TTL_SECONDS (TTL access-токена)
 * - Logging:   LOG_LEVEL (pino уровень), LOG_FORMAT
 * - Tracing:   REQUEST_ID_HEADER (заголовок для сквозной трассировки X-Request-ID)
 */
const EnvSchema = z.object({
  /** Среда запуска: "development" | "production" | "test" */
  ENV: z.string().default("development"),

  /** Порт Next.js фронтенда */
  WEB_PORT: z.coerce.number().default(3000),
  /** Хост NestJS API (для межсервисного взаимодействия; в Docker = имя сервиса "api") */
  API_HOST: z.string().default("localhost"),
  /** Порт NestJS API (основной REST API) */
  API_PORT: z.coerce.number().default(8080),
  /** Хост Fastify AI-сервиса (для межсервисного взаимодействия; в Docker = имя сервиса "ai") */
  AI_HOST: z.string().default("localhost"),
  /** Порт Fastify AI-сервиса (OpenAI, ElevenLabs) */
  AI_PORT: z.coerce.number().default(8081),

  /** PostgreSQL connection string (обязательна) */
  DATABASE_URL: z.string(),
  /**
   * Redis connection string (обязательна).
   * Используется BullMQ для очереди заданий и QueueModule в API.
   */
  REDIS_URL: z.string(),
  /** ClickHouse HTTP URL для записи аналитики (опционально) */
  CLICKHOUSE_URL: z.string().optional(),

  // ─── S3 / Cloudflare R2 ─────────────────────────────────────────────────────
  // Все поля опциональны. Если не заданы — TTS отдаёт бинарный аудио-поток.
  // Если заданы — TTS загружает mp3 в R2/S3 и возвращает presigned URL.
  // Для Cloudflare R2: S3_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com, S3_REGION=auto
  /** Эндпоинт R2/S3, например: https://<account_id>.r2.cloudflarestorage.com */
  S3_ENDPOINT: z.string().optional(),
  /** AWS регион (для Cloudflare R2 — "auto") */
  S3_REGION: z.string().optional(),
  /** S3 / R2 Access Key ID */
  S3_ACCESS_KEY: z.string().optional(),
  /** S3 / R2 Secret Access Key */
  S3_SECRET_KEY: z.string().optional(),
  /** Название бакета для медиафайлов */
  S3_BUCKET: z.string().optional(),
  /** Публичный базовый URL для отдачи файлов браузеру (кастомный домен или *.r2.dev) */
  S3_PUBLIC_URL: z.string().optional(),

  // ─── JWT Auth ───────────────────────────────────────────────────────────────
  /** Секретный ключ HMAC для подписи JWT access-токенов (обязателен) */
  JWT_SECRET: z.string(),
  /**
   * TTL access-токена в секундах.
   * По умолчанию 604800 = 7 дней.
   * Refresh-токены живут 30 дней (константа REFRESH_TOKEN_TTL_DAYS в auth.service.ts).
   */
  JWT_TTL_SECONDS: z.coerce.number().default(604800),

  // ─── Logging (Pino) ─────────────────────────────────────────────────────────
  /** Уровень логирования: "trace" | "debug" | "info" | "warn" | "error" | "fatal" */
  LOG_LEVEL: z.string().default("info"),
  /** Формат вывода: "json" для production, "pretty" для локальной разработки */
  LOG_FORMAT: z.string().default("json"),

  // ─── Email (Resend) ─────────────────────────────────────────────────────────
  /** API-ключ Resend для отправки email (опционально) */
  RESEND_API_KEY: z.string().optional(),
  /** Email отправителя, например: noreply@yourdomain.com */
  RESEND_FROM: z.string().optional(),
  /** Публичный URL фронтенда (для ссылок в письмах верификации) */
  WEB_URL: z.string().optional().default("http://localhost:3000"),

  // ─── Cloudflare Turnstile ───────────────────────────────────────────────────
  /** Секретный ключ Turnstile для серверной верификации капчи */
  TURNSTILE_SECRET_KEY: z.string().optional(),

  // ─── PostHog (product analytics) ────────────────────────────────────────────
  /**
   * Project API-ключ PostHog (server-side capture из NestJS).
   * Если не задан — серверная аналитика превращается в no-op (ничего не ломается).
   */
  POSTHOG_KEY: z.string().optional(),
  /** Хост инстанса PostHog. По умолчанию — облако EU-региона. */
  POSTHOG_HOST: z.string().default("https://eu.i.posthog.com"),

  // ─── Secrets encryption ─────────────────────────────────────────────────────
  /**
   * Ключ AES-256-GCM для шифрования секретов в БД (токены Telegram-ботов).
   * 32 байта в base64 или hex: `openssl rand -base64 32`. Опционален, пока
   * нет функций, хранящих секреты.
   */
  SECRETS_ENC_KEY: z.string().optional(),

  // ─── Internal API ───────────────────────────────────────────────────────────
  /**
   * Общий секрет для /internal/* в API (вызовы из ai и worker).
   * Задаётся одинаковым в api, ai и worker: `openssl rand -hex 32`.
   * Без него API отклоняет /internal/* везде, кроме ENV=development и ENV=test.
   */
  INTERNAL_API_TOKEN: z.string().optional(),

  // ─── Payments ───────────────────────────────────────────────────────────────
  /**
   * Публичный базовый URL API для webhook платежей (без завершающего слэша).
   * По умолчанию — `${WEB_URL}/api-proxy`. Ключи провайдеров задаются в админке.
   */
  PAYMENTS_PUBLIC_BASE_URL: z.string().optional(),

  // ─── Telegram ───────────────────────────────────────────────────────────────
  /**
   * Публичный базовый URL API для webhook Telegram (без завершающего слэша).
   * По умолчанию — `${WEB_URL}/api-proxy` (Next-прокси пересылает запрос в API).
   * Telegram требует HTTPS.
   */
  TELEGRAM_WEBHOOK_BASE_URL: z.string().optional(),
  /**
   * "true" — получать обновления через getUpdates (polling) вместо webhook:
   * для локальной разработки без публичного HTTPS.
   */
  TELEGRAM_POLLING: z.string().optional(),

  // ─── Прямой эфир (/live) ────────────────────────────────────────────────────
  // Адреса, токен relay-kit и персонаж задаются в админке: «Прямой эфир».
  /** Сколько ждать возвращения потока, прежде чем закрыть сессию эфира */
  LIVE_OFFLINE_GRACE_MS: z.coerce.number().int().min(0).default(30_000),
  /** Лимит длины сообщения; relay-kit принимает не больше 300 */
  LIVE_CHAT_MAX_CHARS: z.coerce.number().int().min(1).max(300).default(300),
  LIVE_CHAT_MIN_INTERVAL_MS: z.coerce.number().int().min(0).max(60_000).default(2_000),
  LIVE_CHAT_MAX_PER_MIN: z.coerce.number().int().min(1).default(10),
  LIVE_CHAT_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(30),
  LIVE_CHAT_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  /** Лимит WebSocket-соединений на один инстанс API */
  LIVE_WS_MAX_CLIENTS: z.coerce.number().int().min(1).default(500),
  /** Разрешённые Origin через запятую; по умолчанию — origin из WEB_URL */
  LIVE_WS_ORIGINS: z.string().optional(),
  /** Сколько доверенных прокси перед API дописывают X-Forwarded-For (0 — не доверять) */
  LIVE_WS_TRUSTED_PROXIES: z.coerce.number().int().min(0).default(1),

  // ─── Request Tracing ────────────────────────────────────────────────────────
  /**
   * Имя HTTP-заголовка для сквозной трассировки запросов (X-Request-ID).
   * API и AI-сервис читают этот заголовок из входящего запроса и
   * пробрасывают его обратно в ответе для корреляции логов.
   */
  REQUEST_ID_HEADER: z.string().default("x-request-id"),
});

/** Типизированный объект конфига (инференс из Zod-схемы) */
export type AppEnv = z.infer<typeof EnvSchema>;

/** Заголовок с общим секретом для вызовов /internal/* в API */
export const INTERNAL_TOKEN_HEADER = "x-internal-token";

/** Заголовки авторизации для вызовов /internal/* из ai и worker. */
export function internalAuthHeaders(env: Pick<AppEnv, "INTERNAL_API_TOKEN">): Record<string, string> {
  return env.INTERNAL_API_TOKEN ? { [INTERNAL_TOKEN_HEADER]: env.INTERNAL_API_TOKEN } : {};
}

/**
 * Загружает и валидирует переменные окружения.
 *
 * Вызывать один раз при старте модуля/сервиса.
 *
 * @param overrides — опциональный объект для переопределения значений (удобен в тестах)
 * @returns Валидированный и типизированный объект `AppEnv`
 * @throws {ZodError} если обязательные переменные отсутствуют или имеют неверный формат
 *
 * @example
 * const env = loadEnv();
 * console.log(env.API_PORT); // 8080
 *
 * // В тесте:
 * const env = loadEnv({ JWT_SECRET: "test-secret", DATABASE_URL: "postgresql://..." });
 */
export function loadEnv(overrides?: Record<string, string | undefined>): AppEnv {
  // Объединяем process.env с переопределениями (overrides имеют приоритет)
  const data = { ...process.env, ...(overrides ?? {}) };
  return EnvSchema.parse(data);
}
