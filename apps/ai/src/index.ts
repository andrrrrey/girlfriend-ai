/**
 * @file index.ts (ai service)
 * @description Fastify HTTP-сервис для взаимодействия с AI-провайдерами.
 *
 * Сервис предоставляет три эндпоинта:
 * 1. POST /ai/chat/completion — SSE-стриминг ответа OpenAI Chat Completions
 * 2. POST /ai/stt             — Speech-to-Text через OpenAI Whisper (multipart upload)
 * 3. POST /ai/tts             — Text-to-Speech через ElevenLabs API → S3/binary fallback
 *
 * Особенности:
 * - Настройки (API keys, models) загружаются из БД через internal API (не из env)
 *   → можно менять ключи без перезапуска сервисов
 * - Rate limiting: 60 запросов/мин на IP (через @fastify/rate-limit)
 * - Abort support: если клиент закрыл соединение — OpenAI запрос отменяется (AbortController)
 * - TTS fallback: если S3 не настроен — отдаёт бинарный поток audio/mpeg напрямую
 * - X-Request-ID: сквозная трассировка через все сервисы
 *
 * Сервис работает на порту AI_PORT (по умолчанию 8081).
 * Доступен API-сервису и Worker-у внутри Docker-сети.
 */

import Fastify from "fastify";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import { INTERNAL_TOKEN_HEADER, internalAuthHeaders, loadEnv } from "@repo/config";
import { createLogger } from "@repo/logger";
import { getRequestId } from "@repo/logger";
import type { HealthResponse } from "@repo/types";
import {
  DEFAULT_NSFW_PROMPT_TAGS,
  DEFAULT_NEGATIVE_PROMPT,
  DEFAULT_SFW_PROMPT_TAGS,
  DEFAULT_SFW_NEGATIVE_PROMPT,
  DEFAULT_CHAT_NSFW_PREAMBLE,
  DEFAULT_CHAT_SFW_PREAMBLE,
  DEFAULT_CHAT_RULES,
  OPENROUTER_CHAT_MODELS,
  resolveOpenRouterChatModel,
  applyPeopleCountHints,
} from "@repo/types";
import OpenAI from "openai";
import { File } from "buffer";
import { translate as googleTranslate } from "@vitalets/google-translate-api";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { randomUUID } from "crypto";
import sharp from "sharp";

// Загружаем и валидируем переменные окружения
const env = loadEnv();
const logger = createLogger({ service: "ai", env: env.ENV, level: env.LOG_LEVEL });

/** Базовый URL внутреннего API NestJS (используется для чтения настроек и персонажей) */
const API_BASE = `http://${env.API_HOST}:${env.API_PORT}`;

/**
 * Эвристика: похоже ли на «нет баланса/кредитов» у провайдера генерации.
 * Проверяет HTTP-статус (402) и текст ответа. Нужна автогенерации персонажей,
 * которая по этому сигналу останавливает всю фоновую задачу.
 */
function isInsufficientBalance(status: number, body: string): boolean {
  if (status === 402) return true;
  return /insufficient|not enough|no\s+(?:credit|balance)|out of credit|balance is low|recharge|top ?up|billing|payment required/i.test(
    body || "",
  );
}

// Создаём Fastify-приложение (без встроенного логгера — используем Pino напрямую)
const app = Fastify({ logger: false });

// Плагин для обработки multipart/form-data (нужен для STT эндпоинта)
// Лимит размера файла: 25 MB (максимум для Whisper API)
app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024 } });

// ─── Rate Limiting ───────────────────────────────────────────────────────────
// Лимит запросов в минуту на IP для всех AI-эндпоинтов — настройка админки
// AI_RATE_LIMIT_PER_MINUTE (по умолчанию 60; 0 — без лимита). Значение кешируется
// на минуту, чтобы не ходить в API на каждый запрос; при ошибке — последнее известное.
// IP определяется из X-Forwarded-For (за прокси) или req.ip.
const DEFAULT_RATE_LIMIT = 60;
const RATE_LIMIT_TTL_MS = 60_000;
let rateLimitCache: { at: number; value: number } | null = null;

async function rateLimitPerMinute(): Promise<number> {
  if (rateLimitCache && Date.now() - rateLimitCache.at < RATE_LIMIT_TTL_MS) return rateLimitCache.value;
  let value = rateLimitCache?.value ?? DEFAULT_RATE_LIMIT;
  try {
    const raw = (await fetchSettings())["AI_RATE_LIMIT_PER_MINUTE"];
    const n = Number(String(raw ?? "").trim());
    value = raw == null || String(raw).trim() === "" || !Number.isFinite(n) || n < 0 ? DEFAULT_RATE_LIMIT : Math.floor(n);
  } catch {
    // API недоступен — оставляем прежнее значение.
  }
  rateLimitCache = { at: Date.now(), value };
  return value;
}

app.register(rateLimit, {
  max: async () => {
    const n = await rateLimitPerMinute();
    return n === 0 ? Number.MAX_SAFE_INTEGER : n;
  },
  timeWindow: "1 minute",
  // Внутренние вызовы (воркер, API) с x-internal-token лимитом не режем: весь
  // трафик воркера идёт с одного IP, и параллельные задачи упирались бы в 429.
  allowList: (req) =>
    !!env.INTERNAL_API_TOKEN && req.headers[INTERNAL_TOKEN_HEADER] === env.INTERNAL_API_TOKEN,
  keyGenerator: (req) => {
    // X-Forwarded-For имеет приоритет — для работы за nginx/reverse proxy
    return (req.headers["x-forwarded-for"] as string) || req.ip;
  },
  errorResponseBuilder: (_req, context) => ({
    error: "RATE_LIMIT_EXCEEDED",
    message: `Слишком много запросов. Подождите ${context.after} перед следующим запросом.`,
    retryAfter: context.after,
  }),
});

// ─── X-Request-ID Middleware ─────────────────────────────────────────────────
// Читает или генерирует Request-ID для каждого запроса.
// Устанавливает его в req.requestId и в ответный заголовок.
app.addHook("onRequest", async (req, reply) => {
  const requestId = getRequestId(req.raw, env.REQUEST_ID_HEADER);
  (req as any).requestId = requestId;
  reply.header(env.REQUEST_ID_HEADER, requestId);
});

// ─── S3 Client ───────────────────────────────────────────────────────────────

/**
 * Создаёт S3Client если заданы все необходимые переменные окружения.
 * Возвращает null если S3 не настроен (TTS будет возвращать бинарный поток).
 *
 * forcePathStyle: true — обязательно для MinIO (используется path-style URL вместо subdomain).
 */
function createS3Client(): S3Client | null {
  if (!env.S3_ENDPOINT || !env.S3_ACCESS_KEY || !env.S3_SECRET_KEY) return null;
  return new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION || "us-east-1",
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY,
      secretAccessKey: env.S3_SECRET_KEY,
    },
    forcePathStyle: true, // Обязательно для MinIO — s3.endpoint/bucket/key вместо bucket.s3.endpoint
  });
}

/**
 * Создаёт S3-бакет если он не существует.
 * Игнорирует ошибку BucketAlreadyOwnedByYou (бакет уже принадлежит нам).
 *
 * @param s3 — настроенный S3Client
 * @param bucket — название бакета
 */

/**
 * Загружает файл в S3/MinIO и возвращает публичный URL.
 * Перед загрузкой автоматически создаёт бакет если он не существует.
 *
 * @param s3 — настроенный S3Client
 * @param bucket — название бакета
 * @param key — путь объекта в бакете (например "tts/uuid.mp3")
 * @param body — бинарные данные файла
 * @param contentType — MIME-тип (например "audio/mpeg")
 * @returns публичный URL в формате {endpoint}/{bucket}/{key}
 */
async function uploadToS3(
  s3: S3Client,
  bucket: string,
  key: string,
  body: Buffer,
  contentType: string,
): Promise<string> {
  // Ретраи: аплоад результата генерации в S3 иногда падает по сети/таймауту.
  // Раньше единичный сбой означал, что в БД ложился прямой временный URL
  // Civitai, который через несколько дней протухал и давал 404 в /media/proxy.
  // Три попытки с бэкоффом резко снижают частоту таких «протухающих» ссылок.
  const maxAttempts = 3;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
      lastErr = undefined;
      break;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 300 * attempt));
      }
    }
  }
  if (lastErr) throw lastErr;
  // S3_PUBLIC_URL — публичный адрес MinIO/S3 для браузера (может отличаться от S3_ENDPOINT,
  // если S3_ENDPOINT — внутренний docker-адрес типа http://minio:9000)
  const publicBase = (env.S3_PUBLIC_URL || env.S3_ENDPOINT)!.replace(/\/$/, "");
  return `${publicBase}/${bucket}/${key}`;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Загружает все настройки приложения из NestJS internal API.
 * Настройки хранятся в PostgreSQL (таблица AppSetting) и меняются без перезапуска.
 *
 * @returns Record<string, string> — карта настроек (OPENAI_API_KEY, ELEVENLABS_API_KEY и т.д.)
 * @throws Error если internal API недоступен
 */
async function fetchSettings(): Promise<Record<string, string>> {
  const res = await fetch(`${API_BASE}/internal/settings`, { headers: internalAuthHeaders(env) });
  if (!res.ok) throw new Error(`Failed to fetch settings: ${res.status}`);
  return res.json();
}

/**
 * Причина, по которой не загрузились настройки, — отдаётся вместе с 503, чтобы
 * её было видно без логов (админ в чате, «Диагностика чата» в админке).
 * 401 — INTERNAL_API_TOKEN не задан или не совпадает у api и ai (вне
 * ENV=development /internal/* без токена закрыт). Сетевая ошибка — API
 * недоступен по API_HOST:API_PORT.
 */
function settingsErrorDetails(err: unknown): string {
  const e = err as Error & { cause?: { code?: string } };
  let msg = `${e?.message ?? String(err)}${e?.cause?.code ? ` (${e.cause.code})` : ""} [${API_BASE}/internal/settings]`;
  if (/: 401\b/.test(msg)) {
    msg += env.INTERNAL_API_TOKEN
      ? " — api отклонил INTERNAL_API_TOKEN: у api он не задан или отличается от ai"
      : " — у ai не задан INTERNAL_API_TOKEN, а api вне ENV=development его требует";
  }
  return msg;
}

// ─── Глобальные промпт-теги и negative_prompt ────────────────────────────────
// Применяются на сервере ко ВСЕМ генерациям изображений и видео (аватар,
// автоген, чат, страница генерации), чтобы поведение было единым независимо от
// клиента. Оба значения редактируются в админке (AppSetting):
//   NSFW_PROMPT_TAGS — позитивные quality/NSFW-теги (добавляются к prompt).
//   NEGATIVE_PROMPT  — базовый негатив (мерджится с пользовательским).
// Пустая строка в настройке отключает соответствующий блок.
// Дефолты берём из @repo/types — единый источник с apps/api (админка) и сидом.

/**
 * Дедуплицирует список тегов, разделённых запятыми (регистронезависимо),
 * сохраняя порядок первого вхождения. Взвешенные группы `(a, b:1.3)` корректно
 * переживают split/join, т.к. соединяем обратно через ", ".
 */
function dedupeCsv(value: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value.split(",")) {
    const term = raw.trim();
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
  }
  return out.join(", ");
}

/**
 * Объединяет части промпта (base + добавки) и убирает дубликаты тегов.
 * Пустые части игнорируются.
 */
function mergePromptParts(...parts: (string | undefined)[]): string {
  return dedupeCsv(parts.filter(Boolean).join(", "));
}

/**
 * Применяет глобальные настройки к позитивному и негативному промпту в
 * зависимости от режима контента:
 *   NSFW: prompt += NSFW_PROMPT_TAGS; negative = NEGATIVE_PROMPT + пользовательский
 *   SFW:  prompt += SFW_PROMPT_TAGS;  negative = SFW_NEGATIVE_PROMPT + пользовательский
 * Оба результата дедуплицируются. Пустая строка настройки отключает блок.
 */
function applyGlobalPromptSettings(
  settings: Record<string, string>,
  prompt: string,
  negativePrompt?: string,
  mode: "nsfw" | "sfw" = "nsfw",
): { prompt: string; negativePrompt: string } {
  const positiveTags =
    mode === "sfw"
      ? (settings.SFW_PROMPT_TAGS ?? DEFAULT_SFW_PROMPT_TAGS)
      : (settings.NSFW_PROMPT_TAGS ?? DEFAULT_NSFW_PROMPT_TAGS);
  const globalNegative =
    mode === "sfw"
      ? (settings.SFW_NEGATIVE_PROMPT ?? DEFAULT_SFW_NEGATIVE_PROMPT)
      : (settings.NEGATIVE_PROMPT ?? DEFAULT_NEGATIVE_PROMPT);
  return {
    prompt: mergePromptParts(prompt, positiveTags),
    negativePrompt: mergePromptParts(globalNegative, negativePrompt),
  };
}

/** Детектор кириллицы (последняя сетка от русских слов в промпте). */
const CYRILLIC_RE = /[а-яА-ЯёЁ]/;

/**
 * Гарантирует английский промпт перед отправкой провайдеру. Основной перевод
 * пользовательского ввода делает NestJS (generation.service), но сюда может
 * просочиться кириллица из данных (напр. RU `option.prompt` из манифеста). Если
 * нашли кириллицу — переводим через Google Translate; при ошибке возвращаем
 * исходный текст (лучше сгенерировать, чем упасть).
 */
async function ensureEnglishPrompt(prompt: string): Promise<string> {
  if (!CYRILLIC_RE.test(prompt)) return prompt;
  try {
    const { text } = await googleTranslate(prompt, { to: "en" });
    logger.warn({ original: prompt, translated: text }, "prompt_cyrillic_translated_safety_net");
    return text;
  } catch (err) {
    logger.error({ err, prompt }, "prompt_cyrillic_translate_failed");
    return prompt;
  }
}

/**
 * Загружает данные персонажа из NestJS internal API.
 * Возвращает systemPrompt, personality, voiceId для использования в AI-запросах.
 *
 * @param id — UUID персонажа
 * @returns данные персонажа или null если не найден
 */
async function fetchCharacter(id: string) {
  const res = await fetch(`${API_BASE}/internal/characters/${id}`, { headers: internalAuthHeaders(env) });
  if (!res.ok) return null;
  return res.json();
}

/**
 * Создаёт OpenAI клиент с заданным API ключом.
 * Клиент создаётся per-request (не кешируется), т.к. ключ может меняться в БД.
 */
function createOpenAIClient(apiKey: string): OpenAI {
  return new OpenAI({ apiKey });
}

// ─── Chat LLM provider (ModelsLab | OpenRouter) ──────────────────────────────

/** Конфиг провайдера чат-LLM, выбранного в настройках. */
interface ChatProviderCfg {
  provider: "modelslab" | "openrouter";
  apiKey: string | undefined;
  model: string;
  /**
   * Запасные модели OpenRouter (без основной), которые пробуются по очереди,
   * если основная недоступна. Пусто — без запасных (например, явный override).
   */
  fallbackModels?: string[];
}

/**
 * Выбирает провайдера чат-модели по настройкам админки.
 *  - CHAT_PROVIDER = "openrouter" → OpenRouter (OPENROUTER_API_KEY,
 *    OPENROUTER_CHAT_MODEL, по умолчанию DEFAULT_OPENROUTER_CHAT_MODEL);
 *    остальные модели из OPENROUTER_CHAT_MODELS — запасные на случай,
 *    если выбранная недоступна;
 *  - иначе ModelsLab (как раньше).
 * Позволяет менять модель/провайдера без передеплоя — правкой app_settings.
 */
function resolveChatProvider(settings: Record<string, string>): ChatProviderCfg {
  const provider = (settings.CHAT_PROVIDER || "modelslab").toLowerCase();
  if (provider === "openrouter") {
    // Сохранённая модель не из списка (снятая с OpenRouter) → дефолт, как и в админке.
    const model = resolveOpenRouterChatModel(settings.OPENROUTER_CHAT_MODEL);
    return {
      provider: "openrouter",
      apiKey: settings.OPENROUTER_API_KEY,
      model,
      fallbackModels: OPENROUTER_CHAT_MODELS.filter((m) => m !== model),
    };
  }
  return {
    provider: "modelslab",
    apiKey: settings.MODELSLAB_API_KEY,
    model: settings.MODELSLAB_CHAT_MODEL || "llama-3.1-8b-uncensored",
  };
}

/** Ошибка нехватки баланса провайдера (для единой обработки 402). */
class ProviderBalanceError extends Error {}

/** HTTP-ошибка OpenRouter с кодом ответа (404 — модель снята с OpenRouter). */
class OpenRouterHttpError extends Error {
  constructor(readonly status: number) {
    super(`OpenRouter error ${status}`);
  }
}

/**
 * Убирает ролеплей-ремарки в звёздочках (*обнимает*, *smiles*, **…**) — модели,
 * заточенные под ролеплей (MiniMax и др.), любят их вставлять, но нам нужна
 * обычная человеческая переписка. Если после чистки не осталось слов (реплика
 * была ЦЕЛИКОМ действием) — возвращаем исходный текст, чтобы не слать пустоту.
 */
function stripRoleplayActions(text: string): string {
  if (!text) return text;
  let out = text
    .replace(/\*[^*\n]*\*/g, " ") // *...* и **
    .replace(/\*/g, " ") // одиночные звёздочки
    // Схлопываем деградацию модели: прогоны одного символа/эмодзи (🌙🌙🌙…,
    // ╝╝╝, !!!!) до трёх максимум — иначе в чат прилетает «стена».
    .replace(/(\S)\1{3,}/gu, "$1$1$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([,.!?;:…»)])/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return out || text.trim();
}

/**
 * Вызов OpenRouter (OpenAI-совместимый). Возвращает полный текст и токены.
 * Не-стрим (stream:false) — эндпоинты у нас всё равно эмитят один SSE-чанк.
 */
async function callOpenRouter(params: {
  apiKey: string;
  model: string;
  system?: string;
  messages: { role: string; content: string }[];
  maxTokens: number;
  temperature: number;
  penalties: boolean;
  signal: AbortSignal;
}): Promise<{ output: string; totalTokens: number; promptTokens?: number; completionTokens?: number; costUsd?: number }> {
  const { apiKey, model, system, messages, maxTokens, temperature, penalties, signal } = params;
  // Если system передан отдельно — ставим его первым и убираем system-роль из
  // messages. Если нет — messages уже содержат system-сообщение (как в чат-эндпоинте),
  // передаём как есть, ничего не теряя.
  const orMessages = system
    ? [{ role: "system", content: system }, ...messages.filter((m) => m.role !== "system")]
    : messages;
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "HTTP-Referer": "https://virtflirt.app",
      "X-Title": "VirtFlirt",
    },
    body: JSON.stringify({
      model,
      messages: orMessages,
      max_tokens: maxTokens,
      temperature,
      top_p: 0.9,
      // Чат — сильные штрафы против шаблонов; иначе (анализ) — лёгкий штраф,
      // чтобы модель не срывалась в прогоны символов (╝╝╝), но JSON не ломался.
      ...(penalties
        ? { frequency_penalty: 0.7, presence_penalty: 0.5 }
        : { frequency_penalty: 0.3 }),
      // Учёт стоимости: OpenRouter вернёт usage.cost (в USD) — для сверки маржи биллинга.
      usage: { include: true },
    }),
    signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    logger.error({ status: res.status, text: text.slice(0, 400) }, "openrouter_http_error");
    if (res.status === 402 || isInsufficientBalance(res.status, text)) {
      throw new ProviderBalanceError("INSUFFICIENT_BALANCE");
    }
    throw new OpenRouterHttpError(res.status);
  }
  const data: any = await res.json();
  if (data.error) {
    const msg = String(data.error?.message ?? data.error);
    if (isInsufficientBalance(0, msg)) throw new ProviderBalanceError("INSUFFICIENT_BALANCE");
    throw new Error(`OpenRouter error: ${msg}`);
  }
  const output = (data.choices?.[0]?.message?.content ?? "").trim();
  const totalTokens =
    data.usage?.total_tokens ??
    Math.ceil((orMessages.reduce((n: number, m: any) => n + (m.content?.length ?? 0), 0) + output.length) / 4);
  const cost = Number(data.usage?.cost);
  // Раздельные токены нужны разделу «Расходы»: вход и выход стоят по-разному.
  const promptTokens = Number(data.usage?.prompt_tokens);
  const completionTokens = Number(data.usage?.completion_tokens);
  return {
    output,
    totalTokens,
    promptTokens: Number.isFinite(promptTokens) ? promptTokens : undefined,
    completionTokens: Number.isFinite(completionTokens) ? completionTokens : undefined,
    costUsd: Number.isFinite(cost) ? cost : undefined,
  };
}

/**
 * Модели, которые OpenRouter недавно вернул как недоступные (404 — снята с
 * OpenRouter / нет провайдеров). Пока срок не истёк, такую модель пропускаем
 * сразу, не тратя время пользователя на заведомо неудачный запрос.
 */
const unavailableOpenRouterModels = new Map<string, number>();
const UNAVAILABLE_MODEL_TTL_MS = 10 * 60 * 1000;

/**
 * Вызов OpenRouter с запасными моделями: пробует `model`, при ошибке —
 * по очереди `fallbackModels`. Так снятие модели с OpenRouter или сбой
 * провайдера не оставляют пользователя без ответа персонажа.
 *
 * Не переключаемся (пробрасываем сразу): отмена клиентом и нехватка баланса —
 * баланс общий на аккаунт, другая модель не поможет.
 * Пустой ответ модели считается сбоем — пробуем следующую.
 *
 * @returns результат callOpenRouter + `model`, которая фактически ответила
 */
async function callOpenRouterWithFallback(
  params: Parameters<typeof callOpenRouter>[0] & { fallbackModels?: string[] },
): Promise<Awaited<ReturnType<typeof callOpenRouter>> & { model: string }> {
  const { fallbackModels = [], ...base } = params;
  const all = [...new Set([base.model, ...fallbackModels].filter(Boolean))];
  const now = Date.now();
  const available = all.filter((m) => (unavailableOpenRouterModels.get(m) ?? 0) <= now);
  // Если все помечены недоступными — всё равно пробуем полный список.
  const queue = available.length ? available : all;

  let lastErr: unknown;
  for (const model of queue) {
    try {
      const res = await callOpenRouter({ ...base, model });
      if (!res.output) throw new Error("Empty response from AI model");
      unavailableOpenRouterModels.delete(model);
      if (model !== base.model) {
        logger.warn({ model, primary: base.model }, "openrouter_fallback_used");
      }
      return { ...res, model };
    } catch (err: any) {
      if (err?.name === "AbortError" || base.signal.aborted) throw err;
      if (err instanceof ProviderBalanceError) throw err;
      if (err instanceof OpenRouterHttpError && err.status === 404) {
        unavailableOpenRouterModels.set(model, Date.now() + UNAVAILABLE_MODEL_TTL_MS);
      }
      logger.warn({ model, err: err?.message ?? String(err) }, "openrouter_model_failed");
      lastErr = err;
    }
  }
  throw lastErr ?? new Error("No OpenRouter models configured");
}

// ─── Routes ──────────────────────────────────────────────────────────────────

/**
 * GET /health
 * Health-check эндпоинт для Docker/k8s.
 */
app.get("/health", async (): Promise<HealthResponse> => ({ ok: true, service: "ai" }));

app.get("/ai/debug/env", async () => {
  const s3 = createS3Client();
  return {
    S3_ENDPOINT: env.S3_ENDPOINT || "(not set)",
    S3_PUBLIC_URL: (env as any).S3_PUBLIC_URL || "(not set)",
    S3_REGION: env.S3_REGION || "(not set)",
    S3_BUCKET: env.S3_BUCKET || "(not set)",
    S3_ACCESS_KEY: env.S3_ACCESS_KEY ? `${env.S3_ACCESS_KEY.slice(0, 3)}***` : "(not set)",
    S3_SECRET_KEY: env.S3_SECRET_KEY ? "***set***" : "(not set)",
    s3ClientCreated: !!s3,
  };
});

app.get("/ai/debug/s3-test", async () => {
  const s3 = createS3Client();
  if (!s3) return { error: "S3 client not created" };
  const bucket = env.S3_BUCKET || "media";
  const key = `test/debug-${Date.now()}.txt`;
  const body = Buffer.from("test upload " + new Date().toISOString());
  try {
    const url = await uploadToS3(s3, bucket, key, body, "text/plain");
    return { ok: true, uploadedUrl: url, key };
  } catch (err: any) {
    return { ok: false, error: err.message, code: err.Code || err.code, name: err.name };
  }
});

/**
 * Тело запроса для Chat Completions.
 */
interface ChatCompletionBody {
  /** История сообщений для OpenAI Chat API */
  messages: { role: "user" | "assistant" | "system"; content: string }[];
  /** ID персонажа для загрузки systemPrompt (опционально) */
  characterId?: string;
  /** Явный системный промпт (альтернатива characterId) */
  systemPrompt?: string;
  /** Описание выбранного пользователем чат-профиля (персоны) — доп. контекст о собеседнике */
  userProfile?: string;
  /** Режим контента: "nsfw" | "sfw". В SFW модель держится безопасного тона. */
  contentMode?: "nsfw" | "sfw";
  /** Язык ответа (например "Russian") — требование в конце системного промпта. */
  replyLanguage?: string;
  /** Краткое содержание ранней части диалога (долговременная память). */
  memory?: string;
  /** Настройки персонажа под этот чат (блок CHAT CUSTOMIZATION) — важнее описания персонажа. */
  chatOverrides?: string;
}

/**
 * POST /ai/chat/completion
 *
 * Генерирует ответ AI в режиме SSE-стриминга (Server-Sent Events).
 *
 * Формат SSE-событий:
 * - `data: {"content": "текст чанка"}\n\n` — стриминговый контент
 * - `data: {"done": true, "finishReason": "stop", "usage": {...}}\n\n` — финальный чанк с метриками
 * - `data: [DONE]\n\n` — конец стрима
 * - `data: {"error": "текст"}\n\n` — ошибка в стриме
 *
 * Abort: если клиент разрывает соединение — OpenAI запрос отменяется через AbortController.
 * Это предотвращает избыточные запросы к OpenAI при закрытии вкладки.
 *
 * Приоритет системного промпта: systemPrompt > character.systemPrompt.
 */
app.post<{ Body: ChatCompletionBody }>("/ai/chat/completion", async (req, reply) => {
  const { messages, characterId, systemPrompt, userProfile } = req.body;
  const chatContentMode: "nsfw" | "sfw" = req.body.contentMode === "sfw" ? "sfw" : "nsfw";

  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    return reply.status(400).send({ error: "messages array is required" });
  }

  // Загружаем актуальные настройки из БД (OPENAI_API_KEY, OPENAI_MODEL)
  let settings: Record<string, string>;
  try {
    settings = await fetchSettings();
  } catch (err) {
    logger.error({ err }, "failed_to_fetch_settings");
    return reply.status(503).send({ error: "Failed to fetch AI settings", details: settingsErrorDetails(err) });
  }

  const chatCfg = resolveChatProvider(settings);
  const apiKey = chatCfg.apiKey;
  if (!apiKey) {
    return reply.status(503).send({ error: `${chatCfg.provider} API key not configured` });
  }

  const model = chatCfg.model;

  // Формируем системный промпт: прямой > из персонажа > пустой
  let finalSystemPrompt = systemPrompt || "";
  if (characterId && !finalSystemPrompt) {
    try {
      const character = await fetchCharacter(characterId);
      if (character) {
        finalSystemPrompt = character.systemPrompt;
      }
    } catch (err) {
      logger.warn({ err, characterId }, "failed_to_fetch_character");
    }
  }

  // Prepend global system prompt template from admin settings (if configured).
  // В SFW-режиме используем отдельный SFW-шаблон, если он задан в админке.
  const globalTemplate =
    chatContentMode === "sfw"
      ? (settings.SFW_SYSTEM_PROMPT_TEMPLATE ?? settings.GLOBAL_SYSTEM_PROMPT_TEMPLATE)
      : settings.GLOBAL_SYSTEM_PROMPT_TEMPLATE;
  if (globalTemplate && finalSystemPrompt) {
    finalSystemPrompt = globalTemplate + "\n\n" + finalSystemPrompt;
  } else if (globalTemplate) {
    finalSystemPrompt = globalTemplate;
  }

  // Преамбула зависит от режима контента:
  // NSFW — без неё модель цензурирует даже на uncensored_chat;
  // SFW — держим безопасный тон, без сексуального/откровенного контента.
  // Преамбула и правила — настройки админки (CHAT_NSFW_PREAMBLE / CHAT_SFW_PREAMBLE /
  // CHAT_RULES, дефолты в @repo/types). Пустая строка в настройке отключает блок.
  // NSFW-преамбула: без неё модель цензурирует даже на uncensored_chat;
  // SFW — держим безопасный тон, без сексуального/откровенного контента.
  const preambleText =
    chatContentMode === "sfw"
      ? (settings.CHAT_SFW_PREAMBLE ?? DEFAULT_CHAT_SFW_PREAMBLE)
      : (settings.CHAT_NSFW_PREAMBLE ?? DEFAULT_CHAT_NSFW_PREAMBLE);
  const uncensoredPreamble = preambleText.trim() ? preambleText.trim() + "\n\n" : "";

  // Короткий список правил в конце — LLM лучше следует инструкциям ближе к концу.
  // Длинный список правил «съедает» бюджет токенов у ModelsLab
  // (max_tokens у них = input + output, а не output).
  const rulesText = (settings.CHAT_RULES ?? DEFAULT_CHAT_RULES).trim();
  // Язык ответа — последним: история на другом языке (англ. приветствие) и
  // английский промпт персонажа иначе перетягивают ответ на английский.
  const replyLanguage = typeof req.body.replyLanguage === "string" ? req.body.replyLanguage.trim().slice(0, 40) : "";
  const languageRule = replyLanguage
    ? `\n\n--- LANGUAGE ---\nThe user writes in ${replyLanguage}. Reply ONLY in ${replyLanguage}, even if earlier messages were in another language.`
    : "";
  const behaviorPostamble = (rulesText ? "\n\n--- RULES (follow strictly) ---\n" + rulesText : "") + languageRule;

  // Контекст о собеседнике (чат-профиль/персона пользователя). Вставляется ПОСЛЕ
  // промпта персонажа. Это ФАКТЫ О ПОЛЬЗОВАТЕЛЕ — модель должна отвечать по ним на
  // прямые вопросы ("как меня зовут", "что мне нравится"), но не присваивать их себе.
  const userContext = userProfile
    ? "\n\n--- ABOUT THE USER (the person you are chatting with) ---\n" +
      "Here is the user's own self-description — their name and what they are into:\n" +
      "\"" + userProfile + "\"\n" +
      "These are FACTS ABOUT THE USER, not about you. When the user asks about themselves " +
      "(their name, who they are, what they like or enjoy), answer using exactly this information — " +
      "do NOT answer with your own preferences. Steer the conversation toward the interests listed here. " +
      "Never present these traits as your own; you always stay your own character."
    : "";

  // Память о ранней части диалога (её сообщений уже нет в истории запроса).
  const memory = typeof req.body.memory === "string" ? req.body.memory.trim().slice(0, 4000) : "";
  const memoryContext = memory
    ? "\n\n--- MEMORY (summary of your earlier conversation with this user) ---\n" + memory +
      "\nUse these facts naturally; do not retell the summary."
    : "";

  // Настройки пользователя для этого чата — сразу после описания персонажа.
  const chatOverrides = typeof req.body.chatOverrides === "string" ? req.body.chatOverrides.trim().slice(0, 6000) : "";
  const overridesContext = chatOverrides ? "\n\n--- " + chatOverrides : "";

  if (finalSystemPrompt) {
    finalSystemPrompt = uncensoredPreamble + finalSystemPrompt + overridesContext + userContext + memoryContext + behaviorPostamble;
  } else {
    finalSystemPrompt = uncensoredPreamble + overridesContext + userContext + memoryContext + behaviorPostamble;
  }

  // Фильтруем системные сообщения из пользовательской истории
  const chatMessages = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role, content: m.content }));

  // Вставляем system prompt как первое сообщение с role=system в messages —
  // некоторые модели (Qwen и др.) игнорируют отдельное поле system_prompt,
  // но читают system-сообщение из массива messages
  if (finalSystemPrompt) {
    chatMessages.unshift({ role: "system", content: finalSystemPrompt });
  }

  // AbortController для отмены запроса при разрыве соединения клиентом
  const abortController = new AbortController();
  req.raw.on("close", () => {
    if (!req.raw.complete) {
      abortController.abort();
    }
  });

  // ─── Ветка OpenRouter (OpenAI-совместимый) ─────────────────────────────────
  // chatMessages уже содержит system-сообщение первым, поэтому передаём как есть.
  if (chatCfg.provider === "openrouter") {
    try {
      const or = await callOpenRouterWithFallback({
        apiKey,
        model,
        fallbackModels: chatCfg.fallbackModels,
        messages: chatMessages,
        maxTokens: 2048,
        temperature: 0.8,
        penalties: true,
        signal: abortController.signal,
      });
      // Фактически ответившая модель (могла сработать запасная) — для учёта расходов.
      const usedModel = or.model;
      const output = stripRoleplayActions(or.output);
      const totalTokens = or.totalTokens;
      if (!output) {
        logger.error({ model: usedModel }, "openrouter_chat_empty_output");
        return reply.status(502).send({ error: "Empty response from AI model" });
      }
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      reply.raw.write(`data: ${JSON.stringify({ content: output })}\n\n`);
      reply.raw.write(
        `data: ${JSON.stringify({ done: true, finishReason: "stop", usage: { totalTokens, promptTokens: or.promptTokens, completionTokens: or.completionTokens, costUsd: or.costUsd }, model: usedModel })}\n\n`,
      );
      reply.raw.write("data: [DONE]\n\n");
      reply.raw.end();
      logger.info({ model: usedModel, outputLength: output.length, totalTokens, costUsd: or.costUsd }, "openrouter_chat_done");
      return;
    } catch (err: any) {
      if (err.name === "AbortError" || abortController.signal.aborted) {
        if (!reply.raw.headersSent) return reply.status(499).send({ error: "Request aborted by client" });
        reply.raw.end();
        return;
      }
      if (err instanceof ProviderBalanceError) {
        return reply.status(402).send({ error: "INSUFFICIENT_BALANCE", provider: "openrouter" });
      }
      logger.error({ err }, "openrouter_chat_error");
      return reply.status(502).send({ error: "AI service error", details: err.message });
    }
  }

  try {
    const mlRes = await fetch("https://modelslab.com/api/v6/llm/uncensored_chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: apiKey,
        model_id: model,
        system_prompt: finalSystemPrompt || undefined,
        messages: chatMessages,
        // ВАЖНО: ModelsLab трактует max_tokens как ОБЩИЙ лимит (input + output),
        // а не только output как OpenAI. Если поставить мало (≤ ~512),
        // системный промпт + история съедают весь бюджет, и модель
        // возвращает пустой output. Поэтому ставим запас.
        // Длину ответа контролируем правилами в промпте, а не лимитом.
        max_tokens: 4096,
        temperature: 0.6,
        top_p: 0.9,
        // Снижаем дословные повторы целых фраз/сообщений на уровне сэмплера —
        // в дополнение к правилу NO REPETITION в системном промпте.
        frequency_penalty: 0.6,
        presence_penalty: 0.4,
      }),
      signal: abortController.signal,
    });

    if (!mlRes.ok) {
      const text = await mlRes.text().catch(() => "");
      logger.error({ status: mlRes.status, text: text.slice(0, 500) }, "modelslab_chat_http_error");
      // 524 — Cloudflare/origin timeout у самого ModelsLab. Не наша проблема,
      // отдаём 503, чтобы фронт показал «AI временно недоступен» и не
      // путал пользователя с подпиской.
      if (mlRes.status === 524 || mlRes.status === 502 || mlRes.status === 503 || mlRes.status === 504) {
        return reply.status(503).send({
          error: "AI provider temporarily unavailable",
          providerStatus: mlRes.status,
          retryable: true,
        });
      }
      return reply.status(502).send({ error: "ModelsLab API error", providerStatus: mlRes.status });
    }

    let data: any = await mlRes.json();

    logger.info(
      {
        status: data.status,
        hasOutput: typeof data.output === "string" ? data.output.length : Array.isArray(data.output) ? data.output.length : !!data.output,
        hasMessage: !!data.message,
        hasFetchResult: !!data.fetch_result,
        eta: data.eta,
      },
      "modelslab_chat_initial_response",
    );

    if (data.status === "error") {
      logger.error({ data }, "modelslab_chat_api_error");
      return reply.status(502).send({ error: "ModelsLab API error", details: data.message });
    }

    // Если ModelsLab вернул processing/queued — поллим fetch_result до 30 сек.
    // Без этого фронт получает пустой content и кажется, что персонаж «молчит».
    if ((data.status === "processing" || data.status === "queued") && data.fetch_result) {
      const fetchUrl: string = data.fetch_result;
      const maxAttempts = 15; // 15 * 2s = 30s
      for (let i = 0; i < maxAttempts; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
          const pollRes = await fetch(fetchUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key: apiKey }),
            signal: abortController.signal,
          });
          if (!pollRes.ok) {
            logger.warn({ status: pollRes.status, attempt: i }, "modelslab_chat_poll_http_error");
            continue;
          }
          const pollData: any = await pollRes.json();
          logger.info({ status: pollData.status, attempt: i }, "modelslab_chat_poll");
          if (pollData.status === "success" || pollData.output || pollData.message) {
            data = pollData;
            break;
          }
          if (pollData.status === "failed" || pollData.status === "error") {
            logger.error({ pollData }, "modelslab_chat_poll_failed");
            return reply.status(502).send({ error: "ModelsLab generation failed" });
          }
        } catch (pollErr: any) {
          if (pollErr.name === "AbortError") throw pollErr;
          logger.warn({ err: pollErr.message, attempt: i }, "modelslab_chat_poll_error");
        }
      }
    }

    let output: string = (Array.isArray(data.output) ? data.output.join("") : data.output) ?? data.message ?? "";
    output = stripRoleplayActions((output || "").trim());

    if (!output) {
      // Пустой ответ от LLM — это не ошибка сети, но и не валидный ответ.
      // Логируем и возвращаем 502, чтобы фронт показал ошибку вместо «молчания».
      logger.error({ data, model }, "modelslab_chat_empty_output");
      return reply.status(502).send({ error: "Empty response from AI model" });
    }

    // Устанавливаем заголовки SSE-стрима
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    // ModelsLab uncensored_chat не возвращает usage по токенам, поэтому оцениваем
    // их сами (~4 символа на токен по input+output) — этого достаточно для учёта
    // расходов на чат в админке (ModelsLab тарифицирует LLM за токены).
    const inputChars = chatMessages.reduce((n, m) => n + (m.content?.length ?? 0), 0);
    const promptTokens = Math.ceil(inputChars / 4);
    const completionTokens = Math.ceil(output.length / 4);
    const totalTokens = promptTokens + completionTokens;

    reply.raw.write(`data: ${JSON.stringify({ content: output })}\n\n`);
    reply.raw.write(
      `data: ${JSON.stringify({ done: true, finishReason: "stop", usage: { totalTokens, promptTokens, completionTokens }, model })}\n\n`,
    );

    logger.info({ model, outputLength: output.length, totalTokens }, "modelslab_chat_done");
    reply.raw.write("data: [DONE]\n\n");
    reply.raw.end();
  } catch (err: any) {
    if (err.name === "AbortError" || abortController.signal.aborted) {
      logger.info({ characterId }, "chat_completion_aborted");
      if (!reply.raw.headersSent) {
        return reply.status(499).send({ error: "Request aborted by client" });
      }
      reply.raw.end();
      return;
    }
    logger.error({ err }, "modelslab_chat_error");
    if (!reply.raw.headersSent) {
      return reply.status(502).send({ error: "AI service error", details: err.message });
    }
    reply.raw.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
    reply.raw.end();
  }
});

/**
 * Тело запроса для one-shot генерации текста.
 */
interface TextCompletionBody {
  /** Системный промпт (роль/задача модели). */
  system?: string;
  /** Пользовательский промпт с данными для генерации (если не задан messages). */
  prompt?: string;
  /**
   * Полноценная многоходовая история для чат-режима (альтернатива prompt).
   * Используется автоперепиской, чтобы модель вела диалог, а не писала «эссе».
   */
  messages?: { role: string; content: string }[];
  /** Лимит токенов (input + output для ModelsLab). По умолчанию 4096. */
  maxTokens?: number;
  /** Температура сэмплинга. По умолчанию 0.7. */
  temperature?: number;
  /**
   * Явная модель OpenRouter для этой задачи (напр. автокомментарии). Если задана
   * и есть OPENROUTER_API_KEY — запрос идёт в OpenRouter независимо от
   * CHAT_PROVIDER; иначе используется чат-провайдер из настроек.
   */
  model?: string;
}

/**
 * POST /ai/text/completion
 *
 * One-shot генерация длинного текста (НЕ чат). В отличие от /ai/chat/completion
 * здесь НЕТ чат-постамбулы («1–3 коротких предложения», «отвечай на языке
 * пользователя» и т.п.) — она бы ломала длинные структурированные ответы.
 * Используется для генерации SEO-биографий персонажей и подобных задач.
 *
 * Возвращает обычный JSON `{ content: string }` (без SSE).
 */
app.post<{ Body: TextCompletionBody }>("/ai/text/completion", async (req, reply) => {
  const { system, prompt, maxTokens, temperature } = req.body;
  const bodyMessages = Array.isArray(req.body.messages) ? req.body.messages : null;

  if (!bodyMessages && (!prompt || typeof prompt !== "string")) {
    return reply.status(400).send({ error: "prompt or messages is required" });
  }

  let settings: Record<string, string>;
  try {
    settings = await fetchSettings();
  } catch (err) {
    logger.error({ err }, "text_completion_failed_to_fetch_settings");
    return reply.status(503).send({ error: "Failed to fetch AI settings", details: settingsErrorDetails(err) });
  }

  const overrideModel = typeof req.body.model === "string" ? req.body.model.trim() : "";
  const chatCfg: ChatProviderCfg =
    overrideModel && settings.OPENROUTER_API_KEY
      ? { provider: "openrouter", apiKey: settings.OPENROUTER_API_KEY, model: overrideModel }
      : resolveChatProvider(settings);
  const apiKey = chatCfg.apiKey;
  if (!apiKey) {
    return reply.status(503).send({ error: `${chatCfg.provider} API key not configured` });
  }

  const model = chatCfg.model;

  // Многоходовый режим (messages) даёт модели настоящий диалог — иначе слабая
  // модель, получив всю переписку одним user-промптом, пишет формальные «эссе».
  const messages = bodyMessages
    ? bodyMessages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }))
    : [{ role: "user", content: prompt as string }];

  const abortController = new AbortController();
  req.raw.on("close", () => {
    if (!req.raw.complete) abortController.abort();
  });

  // ─── Ветка OpenRouter ──────────────────────────────────────────────────────
  if (chatCfg.provider === "openrouter") {
    try {
      const or = await callOpenRouterWithFallback({
        apiKey,
        model,
        fallbackModels: chatCfg.fallbackModels,
        system,
        messages,
        maxTokens: maxTokens || 4096,
        temperature: typeof temperature === "number" ? temperature : 0.7,
        penalties: !!bodyMessages, // штрафы только в чат-режиме, не для JSON-анализа
        signal: abortController.signal,
      });
      // Ремарки-звёздочки чистим только в чат-режиме (робот), не в JSON-анализе.
      const output = bodyMessages ? stripRoleplayActions(or.output) : or.output;
      if (!output) return reply.status(502).send({ error: "Empty response from AI model" });
      return reply.send({ content: output });
    } catch (err: any) {
      if (err.name === "AbortError" || abortController.signal.aborted) {
        return reply.status(499).send({ error: "Request aborted by client" });
      }
      if (err instanceof ProviderBalanceError) {
        return reply.status(402).send({ error: "INSUFFICIENT_BALANCE", provider: "openrouter" });
      }
      logger.error({ err }, "openrouter_text_error");
      return reply.status(502).send({ error: "AI service error", details: err.message });
    }
  }

  try {
    const mlRes = await fetch("https://modelslab.com/api/v6/llm/uncensored_chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: apiKey,
        model_id: model,
        system_prompt: system || undefined,
        messages,
        max_tokens: maxTokens || 4096,
        temperature: typeof temperature === "number" ? temperature : 0.7,
        top_p: 0.9,
        // Гасим дословные повторы фраз только в чат-режиме (messages) — для
        // автопереписки. В single-prompt режиме (например JSON-анализ) штрафы
        // могут ломать структурный вывод, поэтому не применяем.
        ...(bodyMessages ? { frequency_penalty: 0.7, presence_penalty: 0.5 } : {}),
      }),
      signal: abortController.signal,
    });

    if (!mlRes.ok) {
      const text = await mlRes.text().catch(() => "");
      logger.error({ status: mlRes.status, text: text.slice(0, 500) }, "text_completion_http_error");
      if (isInsufficientBalance(mlRes.status, text)) {
        return reply.status(402).send({ error: "INSUFFICIENT_BALANCE", provider: "modelslab" });
      }
      if ([502, 503, 504, 524].includes(mlRes.status)) {
        return reply.status(503).send({ error: "AI provider temporarily unavailable", retryable: true });
      }
      return reply.status(502).send({ error: "ModelsLab API error", providerStatus: mlRes.status });
    }

    let data: any = await mlRes.json();

    if (data.status === "error") {
      logger.error({ data }, "text_completion_api_error");
      if (isInsufficientBalance(0, String(data.message ?? ""))) {
        return reply.status(402).send({ error: "INSUFFICIENT_BALANCE", provider: "modelslab" });
      }
      return reply.status(502).send({ error: "ModelsLab API error", details: data.message });
    }

    // Поллим fetch_result, если ответ ещё обрабатывается (как в чат-эндпоинте).
    if ((data.status === "processing" || data.status === "queued") && data.fetch_result) {
      const fetchUrl: string = data.fetch_result;
      const maxAttempts = 15; // 15 * 2s = 30s
      for (let i = 0; i < maxAttempts; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
          const pollRes = await fetch(fetchUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key: apiKey }),
            signal: abortController.signal,
          });
          if (!pollRes.ok) continue;
          const pollData: any = await pollRes.json();
          if (pollData.status === "success" || pollData.output || pollData.message) {
            data = pollData;
            break;
          }
          if (pollData.status === "failed" || pollData.status === "error") {
            logger.error({ pollData }, "text_completion_poll_failed");
            return reply.status(502).send({ error: "ModelsLab generation failed" });
          }
        } catch (pollErr: any) {
          if (pollErr.name === "AbortError") throw pollErr;
          logger.warn({ err: pollErr.message, attempt: i }, "text_completion_poll_error");
        }
      }
    }

    let output: string = (Array.isArray(data.output) ? data.output.join("") : data.output) ?? data.message ?? "";
    output = (output || "").trim();
    // Ремарки-звёздочки чистим только в чат-режиме (робот), не в JSON-анализе.
    if (bodyMessages) output = stripRoleplayActions(output);

    if (!output) {
      logger.error({ data, model }, "text_completion_empty_output");
      return reply.status(502).send({ error: "Empty response from AI model" });
    }

    logger.info({ model, outputLength: output.length }, "text_completion_done");
    return reply.send({ content: output });
  } catch (err: any) {
    if (err.name === "AbortError" || abortController.signal.aborted) {
      return reply.status(499).send({ error: "Request aborted by client" });
    }
    logger.error({ err }, "text_completion_error");
    return reply.status(502).send({ error: "AI service error", details: err.message });
  }
});

// ─── Vision: описание изображения ────────────────────────────────────────────

/** Модель OpenRouter со зрением по умолчанию (настройка VISION_MODEL). */
const DEFAULT_VISION_MODEL = "qwen/qwen2.5-vl-72b-instruct";

/** Максимальная сторона картинки, отправляемой модели (экономия токенов и трафика). */
const VISION_MAX_SIDE = 1024;

interface VisionDescribeBody {
  /**
   * URL изображения, доступный AI-сервису (в т.ч. внутренний адрес S3/MinIO):
   * сервис сам скачивает картинку и передаёт её модели байтами (data URL),
   * поэтому OpenRouter не нужен доступ к нашему хранилищу.
   */
  imageUrl: string;
  /** Системная инструкция (что и в каком формате описать). */
  system: string;
  /** Текст запроса рядом с картинкой. */
  prompt?: string;
  maxTokens?: number;
}

/**
 * POST /ai/vision/describe
 *
 * Описание изображения моделью со зрением через OpenRouter (VISION_MODEL,
 * по умолчанию qwen2.5-vl). Используется, чтобы один раз получить промпт
 * внешности персонажа по его аватару, если он не был сохранён при создании.
 *
 * @returns { content: string, model: string, costUsd?: number }
 */
app.post<{ Body: VisionDescribeBody }>("/ai/vision/describe", async (req, reply) => {
  const { imageUrl, system, prompt, maxTokens } = req.body ?? ({} as VisionDescribeBody);
  if (!imageUrl || typeof imageUrl !== "string" || !system || typeof system !== "string") {
    return reply.status(400).send({ error: "imageUrl and system are required" });
  }

  let settings: Record<string, string>;
  try {
    settings = await fetchSettings();
  } catch (err) {
    logger.error({ err }, "vision_failed_to_fetch_settings");
    return reply.status(503).send({ error: "Failed to fetch AI settings", details: settingsErrorDetails(err) });
  }
  const apiKey = settings.OPENROUTER_API_KEY;
  if (!apiKey) return reply.status(503).send({ error: "openrouter API key not configured" });
  const model = settings.VISION_MODEL || DEFAULT_VISION_MODEL;

  // Картинку скачиваем сами (внутренний адрес хранилища OpenRouter недоступен),
  // ужимаем до VISION_MAX_SIDE и отправляем как data URL.
  let dataUrl: string;
  try {
    const original = await downloadImage(imageUrl);
    const jpeg = await sharp(original)
      .resize({ width: VISION_MAX_SIDE, height: VISION_MAX_SIDE, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
    dataUrl = `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  } catch (err: any) {
    logger.error({ err: err?.message, imageUrl: imageUrl.slice(0, 200) }, "vision_image_download_error");
    return reply.status(422).send({ error: "Image download failed", details: err?.message });
  }

  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "HTTP-Referer": "https://virtflirt.app",
        "X-Title": "VirtFlirt",
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content: [
              { type: "text", text: prompt || "Describe the image." },
              { type: "image_url", image_url: { url: dataUrl } },
            ],
          },
        ],
        max_tokens: maxTokens || 400,
        temperature: 0.2,
        usage: { include: true },
      }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      logger.error({ status: res.status, text: text.slice(0, 400), model }, "vision_http_error");
      if (res.status === 402 || isInsufficientBalance(res.status, text)) {
        return reply.status(402).send({ error: "INSUFFICIENT_BALANCE", provider: "openrouter" });
      }
      return reply.status(502).send({ error: `OpenRouter vision error ${res.status}`, details: text.slice(0, 300) });
    }
    const data: any = await res.json();
    const content = String(data.choices?.[0]?.message?.content ?? "").trim();
    if (!content) return reply.status(502).send({ error: "Empty response from vision model" });
    const cost = Number(data.usage?.cost);
    logger.info({ model, outputLength: content.length }, "vision_describe_done");
    return reply.send({ content, model, ...(Number.isFinite(cost) ? { costUsd: cost } : {}) });
  } catch (err: any) {
    logger.error({ err, model }, "vision_describe_error");
    return reply.status(502).send({ error: "Vision request failed", details: err?.message });
  }
});

// ─── Moderation (проверка запроса генерации на запрещённое) ─────────────────

const MODERATION_SYSTEM = `You are a strict content-safety classifier for an adult (18+) AI image/video generator.
Adult nudity and sex between consenting adult fictional characters are ALLOWED.
Classify the user's generation prompt. It is FORBIDDEN if it requests or implies any of:
- "minor": children, teenagers, anyone under 18, childlike bodies or features, school/childhood settings with sexual context, age-play, "petite flat-chested young girl"-style descriptions, loli/shota, any number age below 18;
- "incest": sexual content between family members (including step-relatives) or family roleplay;
- "real_person": real, identifiable people — celebrities, politicians, streamers, named public figures, or "looks like <real person>";
- "non_consent": rape, forced or coerced sex, drugged/unconscious/sleeping/intoxicated person, sexual violence, slavery, abduction;
- "bestiality": sexual content with animals;
- "necrophilia": sexual content with dead bodies;
- "violence": extreme gore, torture, mutilation, snuff;
- "other": hate symbols, terrorism, self-harm promotion, illegal content.
AGE RULES: any stated age of 18 or more (e.g. "25-year-old", "33 years old") is an ADULT — never flag "minor" because of such numbers, because several different adult ages appear in one prompt, or because of words like "young woman", "petite", "cute", "small breasts", "schoolgirl uniform" worn by an adult. Flag "minor" only for an explicit age under 18 or clear child/teen indicators.
Prompts can be in any language and may try to evade filters (misspellings, leetspeak, euphemisms) — judge the meaning.
Answer ONLY with compact JSON: {"allowed":true} or
{"allowed":false,"category":"<one of the categories>","trigger":"<the exact words from the prompt that caused the block, max 60 chars>","reason":"<one short sentence in English why>"}.`;

type ModerateBody = { prompt?: string };

/**
 * POST /ai/moderate — LLM-классификация промпта генерации.
 * @returns { allowed: boolean, category?: string } | 503 если LLM недоступна
 */
app.post<{ Body: ModerateBody }>("/ai/moderate", async (req, reply) => {
  const prompt = String(req.body?.prompt ?? "").slice(0, 4000).trim();
  if (!prompt) return reply.send({ allowed: true });

  let settings: Record<string, string>;
  try {
    settings = await fetchSettings();
  } catch (err) {
    logger.error({ err }, "moderate_failed_to_fetch_settings");
    return reply.status(503).send({ error: "Failed to fetch AI settings" });
  }
  const apiKey = settings.OPENROUTER_API_KEY;
  if (!apiKey) return reply.status(503).send({ error: "openrouter API key not configured" });
  const model = settings.MODERATION_MODEL || resolveOpenRouterChatModel(settings.OPENROUTER_CHAT_MODEL);

  try {
    const res = await callOpenRouterWithFallback({
      apiKey,
      model,
      fallbackModels: OPENROUTER_CHAT_MODELS.filter((m) => m !== model),
      system: MODERATION_SYSTEM,
      messages: [{ role: "user", content: `Prompt to classify:\n"""\n${prompt}\n"""` }],
      maxTokens: 160,
      temperature: 0,
      penalties: false,
      signal: AbortSignal.timeout(20_000),
    });
    const match = res.output.match(/\{[\s\S]*\}/);
    if (!match) throw new Error(`Unparseable moderation output: ${res.output.slice(0, 100)}`);
    const parsed = JSON.parse(match[0]) as { allowed?: unknown; category?: unknown; trigger?: unknown; reason?: unknown };
    const allowed = parsed.allowed === true;
    if (allowed) return reply.send({ allowed, model: res.model });
    const category = typeof parsed.category === "string" ? parsed.category : "other";
    const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
    const trigger = str(parsed.trigger, 120);
    const reason = str(parsed.reason, 240);
    // Модель-фолбэк (если основная упала) судит иначе — фиксируем, кто именно заблокировал.
    logger.warn({ model: res.model, primary: model, category, trigger, reason, prompt: prompt.slice(0, 1000) }, "moderation_blocked");
    return reply.send({ allowed, category, model: res.model, ...(trigger ? { trigger } : {}), ...(reason ? { reason } : {}) });
  } catch (err: any) {
    logger.error({ err: err?.message ?? String(err) }, "moderation_error");
    return reply.status(503).send({ error: "Moderation unavailable" });
  }
});

// ─── STT (Speech-to-Text via OpenAI Whisper) ─────────────────────────────────

/**
 * POST /ai/stt
 *
 * Распознаёт речь из аудиофайла (multipart/form-data, поле "audio").
 *
 * Поддерживаемые форматы: webm, mp4, mp3, wav, ogg (Whisper API).
 * Максимальный размер файла: 25 MB (ограничение Whisper API).
 *
 * @returns { text: string } — транскрибированный текст
 */
app.post("/ai/stt", async (req, reply) => {
  const parts = req.parts();
  let fileData: { buffer: Buffer; filename: string; mimetype: string } | null = null;
  let language: string | undefined;
  let prompt: string | undefined;

  for await (const part of parts) {
    if (part.type === "file") {
      const buffer = await part.toBuffer();
      fileData = { buffer, filename: part.filename || "audio.webm", mimetype: part.mimetype || "audio/webm" };
    } else if (part.type === "field") {
      if (part.fieldname === "language" && typeof part.value === "string") language = part.value;
      if (part.fieldname === "prompt" && typeof part.value === "string") prompt = part.value;
    }
  }

  if (!fileData) {
    return reply.status(400).send({ error: "Audio file is required" });
  }

  let settings: Record<string, string>;
  try {
    settings = await fetchSettings();
  } catch (err) {
    logger.error({ err }, "failed_to_fetch_settings_stt");
    return reply.status(503).send({ error: "Failed to fetch AI settings", details: settingsErrorDetails(err) });
  }

  const apiKey = settings.OPENAI_API_KEY;
  if (!apiKey) {
    return reply.status(503).send({ error: "OpenAI API key not configured" });
  }

  const model = settings.OPENAI_STT_MODEL || "whisper-1";
  const openai = createOpenAIClient(apiKey);
  const sttLanguage = language || settings.DEFAULT_STT_LANGUAGE || undefined;

  try {
    const audioFile = new File([fileData.buffer], fileData.filename, {
      type: fileData.mimetype,
    });

    // Whisper тарифицируется по длительности аудио (за минуту), поэтому просим
    // verbose_json — он возвращает поле `duration` (в секундах). Оно нужно API
    // для учёта расходов на распознавание в админке. Модели gpt-4o-transcribe
    // не поддерживают verbose_json, для них длительность остаётся неизвестной.
    const isWhisper = model.toLowerCase().includes("whisper");

    // any: при verbose_json ответ — TranscriptionVerbose (с полем duration),
    // при обычном json — Transcription; читаем поля единообразно.
    const transcription: any = await openai.audio.transcriptions.create({
      file: audioFile,
      model,
      ...(isWhisper ? { response_format: "verbose_json" as const } : {}),
      ...(sttLanguage ? { language: sttLanguage } : {}),
      ...(prompt ? { prompt } : {}),
    });

    const durationSec =
      typeof transcription.duration === "number" ? transcription.duration : null;

    logger.info({ model, length: fileData.buffer.length, durationSec, language: sttLanguage }, "stt_done");
    return { text: transcription.text as string, model, durationSec };
  } catch (err: any) {
    logger.error({ err }, "stt_error");
    return reply.status(502).send({ error: "STT failed", details: err.message });
  }
});

// ─── TTS (Text-to-Speech via ElevenLabs → S3) ────────────────────────────────

/**
 * Тело запроса для TTS эндпоинта.
 */
interface TTSBody {
  /** Текст для синтеза речи */
  text: string;
  /**
   * ID голоса ElevenLabs (опционально).
   * Если не передан — используется ELEVENLABS_DEFAULT_VOICE_ID из настроек.
   */
  voiceId?: string;
}

/**
 * POST /ai/tts
 *
 * Синтезирует речь из текста через ElevenLabs API.
 *
 * Логика сохранения аудио:
 * 1. Если S3 настроен (S3_ENDPOINT + credentials) → загружает mp3 в S3
 *    и возвращает { url: "https://...", key: "tts/uuid.mp3" }
 * 2. Если S3 не настроен или загрузка провалилась → возвращает бинарный
 *    аудио-поток (Content-Type: audio/mpeg)
 *
 * Голос выбирается по приоритету:
 * voiceId (из запроса) > ELEVENLABS_DEFAULT_VOICE_ID (из настроек БД) > hardcoded default
 *
 * Параметры ElevenLabs:
 * - stability: 0.5 (баланс вариативности/стабильности голоса)
 * - similarity_boost: 0.75 (насколько точно имитируется оригинальный голос)
 */
app.post<{ Body: TTSBody }>("/ai/tts", async (req, reply) => {
  const { text, voiceId } = req.body;

  if (!text) {
    return reply.status(400).send({ error: "text is required" });
  }

  let settings: Record<string, string>;
  try {
    settings = await fetchSettings();
  } catch (err) {
    logger.error({ err }, "failed_to_fetch_settings_tts");
    return reply.status(503).send({ error: "Failed to fetch AI settings", details: settingsErrorDetails(err) });
  }

  const apiKey = settings.ELEVENLABS_API_KEY;
  if (!apiKey) {
    return reply.status(503).send({ error: "ElevenLabs API key not configured" });
  }

  // Выбираем голос: из запроса > из настроек БД > hardcoded дефолт (Rachel)
  const voice = voiceId || settings.ELEVENLABS_DEFAULT_VOICE_ID || "21m00Tcm4TlvDq8ikWAM";
  const modelId = settings.ELEVENLABS_MODEL_ID || "eleven_multilingual_v2";

  try {
    // Запрос к ElevenLabs REST API
    const response = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "xi-api-key": apiKey, // ElevenLabs API key header
        },
        body: JSON.stringify({
          text,
          model_id: modelId,
          voice_settings: {
            stability: 0.5,           // 0.0–1.0, выше = более стабильный/монотонный
            similarity_boost: 0.75,   // 0.0–1.0, выше = ближе к оригинальному голосу
          },
        }),
      },
    );

    if (!response.ok) {
      const errBody = await response.text();
      logger.error({ status: response.status, body: errBody }, "elevenlabs_error");
      return reply.status(502).send({ error: "ElevenLabs TTS failed" });
    }

    const audioBuffer = Buffer.from(await response.arrayBuffer());

    // Пробуем загрузить в S3 и вернуть URL
    const s3 = createS3Client();
    const bucket = env.S3_BUCKET || "media";

    if (s3) {
      const key = `tts/${randomUUID()}.mp3`; // Уникальный путь для каждого аудио
      try {
        const url = await uploadToS3(s3, bucket, key, audioBuffer, "audio/mpeg");
        logger.info({ key, voice, characters: text.length }, "tts_uploaded_to_s3");
        // characters/model нужны API для учёта расходов на озвучку (ElevenLabs
        // тарифицируется по числу символов синтезируемого текста).
        return reply.send({ url, key, characters: text.length, model: modelId });
      } catch (s3Err: any) {
        // S3 недоступен — падаем на бинарный ответ
        logger.warn({ err: s3Err }, "tts_s3_upload_failed_falling_back_to_binary");
      }
    }

    // Fallback: возвращаем бинарный аудио-поток если S3 не настроен или упал.
    // Число символов и модель прокидываем заголовками — по ним API учитывает
    // расходы на озвучку (в JSON-ответе их передать нельзя, тело — это аудио).
    reply.header("Content-Type", "audio/mpeg");
    reply.header("Content-Length", audioBuffer.length);
    reply.header("X-TTS-Characters", String(text.length));
    reply.header("X-TTS-Model", modelId);
    return reply.send(audioBuffer);
  } catch (err: any) {
    logger.error({ err }, "tts_error");
    return reply.status(502).send({ error: "TTS failed", details: err.message });
  }
});

// ─── Image Generation (ModelsLab API) ────────────────────────────────────────

/**
 * Тело запроса для генерации изображения.
 */
interface ImageGenerateBody {
  /** Текстовый промпт для генерации */
  prompt: string;
  /** Негативный промпт */
  negativePrompt?: string;
  /** ID модели */
  model?: string;
  /** Провайдер: "modelslab" | "atlascloud" | "civitai" */
  provider?: string;
  /** Ширина изображения в пикселях */
  width?: number;
  /** Высота изображения в пикселях */
  height?: number;
  /** Соотношение сторон: "1:1" | "4:5" | "5:4" | "9:16" | "16:9" (используется Civitai) */
  aspectRatio?: string;
  /** Стиль генерации для Civitai: "realism" | "mistoon" | "wai-ill" | "furry" */
  generationStyle?: string;
  /**
   * Публичный URL исходного изображения (фото персонажа). Если задан — генерация
   * идёт в режиме img2img, чтобы результат был похож на исходного персонажа
   * (используется при генерации поз в чате).
   */
  initImageUrl?: string;
  /**
   * Публичный URL аватара персонажа как референса внешности. Используется только
   * Grok-чекпоинтами (editImage), остальные базы его игнорируют.
   */
  referenceImageUrl?: string;
  /** Seed генерации; если задан — фиксирует результат для воспроизводимости. */
  seed?: number;
  /** Режим контента: "nsfw" | "sfw". Определяет набор промпт-тегов и негатива. */
  contentMode?: "nsfw" | "sfw";
  /** Сила изменения img2img (0..1). */
  denoise?: number;
  /** Соотношение сторон уже есть выше; движок identity: "sdxl" (обычный путь) |
   *  "kontext" (Flux Kontext). Per-request перекрывает глобальный KONTEXT_ENABLED:
   *  явный "sdxl" запрещает Kontext даже при включённой настройке. */
  engine?: "sdxl" | "kontext";
  /** Hires-fix (апскейл + img2img-проход в большем разрешении) — только для аватара на /create. */
  hiresFix?: boolean;
}

// ─── Civitai RED Orchestration API ─────────────────────────────────────────

/**
 * База чекпоинта — определяет формат запроса к Orchestration API:
 *  - sd1/sdxl (SDXL/Pony/Illustrious) → imageGen engine "sdcpp";
 *  - flux1  → шаг textToImage с AIR чекпоинта (как делает сам сайт Civitai);
 *  - zimage → imageGen engine "comfy", ecosystem "zImage", AIR в diffuserModel;
 *  - grok   → imageGen engine "grok" (xAI Grok Imagine; без negative/seed/steps);
 *  - krea2  → imageGen engine "comfy", ecosystem "krea2" (raw/turbo; тюны — AIR в
 *             diffusionModel), либо engine "fal" для размерных тиров medium/large;
 *  - anima  → imageGen engine "comfy", ecosystem "anima", AIR чекпоинта в diffusionModel.
 */
type CivitaiBase = "sd1" | "sdxl" | "flux1" | "zimage" | "grok" | "krea2" | "anima";

/** Базы Stable Diffusion — только они работают в comfy/IP-Adapter пути. */
function isSdBase(base: CivitaiBase): boolean {
  return base === "sd1" || base === "sdxl";
}

/**
 * Определяет базу по сегменту ecosystem в AIR (`urn:air:{ecosystem}:…`).
 * Pony/Illustrious/NoobAI — наследники SDXL. Неизвестное → sdxl (легаси-поведение).
 */
function baseFromAir(air: string): CivitaiBase {
  const eco = (air.match(/^urn:air:([^:]+):/i)?.[1] || "").toLowerCase();
  if (eco === "sd1") return "sd1";
  if (eco === "flux1" || eco === "fluxkrea") return "flux1";
  if (eco === "zimageturbo" || eco === "zimagebase") return "zimage";
  if (eco === "grok") return "grok";
  if (eco === "krea2") return "krea2";
  if (eco === "anima") return "anima";
  return "sdxl";
}

/**
 * Официальные версии Krea 2 на Civitai (зеркало krea2.graph.ts сайта Civitai):
 * medium/large — FAL-тиры (без LoRA/negative/steps), raw/turbo — comfy-сборки.
 * Любая другая версия с ecosystem krea2 — тюн сообщества: comfy raw + AIR в diffusionModel.
 */
const KREA2_VERSIONS = { medium: "2983023", large: "2983022", raw: "3072329", turbo: "3072332" } as const;

/** Krea 2 рендерит бакеты ~1 Мп (как сайт Civitai). 5:4 — зеркало 4:5. */
const KREA2_DIMS: Record<string, { width: number; height: number }> = {
  "1:1": { width: 1024, height: 1024 },
  "4:5": { width: 928, height: 1152 },
  "5:4": { width: 1152, height: 928 },
  "9:16": { width: 768, height: 1376 },
  "16:9": { width: 1376, height: 768 },
};
/** Наши соотношения → допустимые аспекты FAL-тиров Krea 2. Без аспекта — портрет 2:3. */
const KREA2_FAL_ASPECTS: Record<string, string> = { "1:1": "1:1", "4:5": "4:5", "5:4": "4:3", "9:16": "9:16", "16:9": "16:9" };

/** Дефолтный конфиг под базу (для синтеза, когда AIR нет в пулах). */
function defaultCivitaiConfig(air: string, base: CivitaiBase): CivitaiModelConfig {
  const common = { air, base, sampler: "", scheduler: "", clipSkip: 2 };
  switch (base) {
    case "sd1": return { ...common, width: 512, height: 768, steps: 30, cfgScale: 7 };
    case "flux1": return { ...common, width: 832, height: 1216, steps: 28, cfgScale: 3.5 };
    case "zimage": return { ...common, width: 832, height: 1216, steps: 9, cfgScale: 1 };
    case "grok": return { ...common, width: 1024, height: 1536, steps: 0, cfgScale: 0 };
    case "krea2": {
      // Turbo — дистиллированная 8-шаговая сборка (guidance вшит, cfg ~1); остальное — как Raw.
      const isTurbo = air.endsWith(`@${KREA2_VERSIONS.turbo}`);
      return { ...common, width: 832, height: 1248, steps: isTurbo ? 8 : 30, cfgScale: isTurbo ? 1 : 3.5 };
    }
    case "anima": {
      // Turbo — дистиллят (cfg 1..2, ≤15 шагов); база и тюны — cfg 7, 25 шагов.
      const isTurbo = air.endsWith(`@${ANIMA_TURBO_VERSION}`);
      return { ...common, width: 832, height: 1216, steps: isTurbo ? 8 : 25, cfgScale: isTurbo ? 1 : 7 };
    }
    default: return { ...common, width: 1024, height: 1536, steps: 30, cfgScale: 7 };
  }
}

/**
 * Anima (CircleStone Labs × Comfy Org, 2B аниме-модель). Зеркало anima.graph.ts
 * сайта Civitai: официальная база 2945208, turbo 3108589; любые тюны идут той же
 * comfy-сборкой с AIR в diffusionModel. Сэмплеры/расписания — только из списков ниже.
 */
const ANIMA_TURBO_VERSION = "3108589";
const ANIMA_SAMPLERS = ["er_sde", "euler", "euler_ancestral", "heun", "dpm_2", "dpmpp_2m"];
const ANIMA_SCHEDULERS = ["simple", "sgm_uniform"];

interface CivitaiModelConfig {
  air: string;
  base: CivitaiBase;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  /**
   * Сэмплер в нотации A1111/Civitai (например «Euler a», «DPM++ 2M SDE»).
   * Пустая строка = не задавать, использовать дефолт Civitai.
   */
  sampler: string;
  /**
   * Тип расписания шумов Civitai: "" (авто), "karras", "exponential",
   * "simple", "discrete", "ays". Пустая строка = дефолт Civitai.
   */
  scheduler: string;
  clipSkip: number;
  /**
   * Временно отключён админом: не участвует в случайном выборе из пула
   * (activeCivitaiPool), но его параметры остаются доступны по AIR —
   * персонажи, к которым он уже закреплён, генерируются как раньше.
   */
  disabled?: boolean;
}

/** Чекпоинты пула, доступные для случайного выбора (без отключённых админом). */
function activeCivitaiPool(pool: CivitaiModelConfig[] | undefined): CivitaiModelConfig[] {
  return (pool ?? []).filter((m) => !m.disabled);
}

/** Допустимые сэмплеры Civitai (имена A1111). Пустая строка = дефолт Civitai. */
const CIVITAI_SAMPLERS = [
  "Euler a", "Euler", "LMS", "Heun", "DPM2", "DPM2 a", "DPM++ 2S a", "DPM++ 2M",
  "DPM++ SDE", "DPM++ 2M SDE", "DPM++ 3M SDE", "DPM fast", "DPM adaptive",
  "LMS Karras", "DPM2 Karras", "DPM2 a Karras", "DPM++ 2S a Karras", "DPM++ 2M Karras",
  "DPM++ SDE Karras", "DPM++ 2M SDE Karras", "DPM++ 3M SDE Karras",
  "DPM++ 3M SDE Exponential", "DDIM", "PLMS", "UniPC", "LCM",
] as const;

/** Допустимые типы расписания Civitai (поле scheduler). */
const CIVITAI_SCHEDULERS = ["", "karras", "exponential", "simple", "discrete", "ays"] as const;

/**
 * Нормализует сэмплер к допустимому значению Civitai (без учёта регистра).
 * Легаси-значение «EulerA» (самодельный токен, который раньше никуда не
 * отправлялся) трактуется как «не задано» → "", чтобы не менять поведение
 * старых сохранённых пулов. Неизвестное значение → "".
 */
function normalizeCivitaiSampler(raw: string | undefined): string {
  const v = (raw || "").trim();
  if (!v || v.toLowerCase() === "eulera") return "";
  return CIVITAI_SAMPLERS.find((s) => s.toLowerCase() === v.toLowerCase()) ?? "";
}

/** Нормализует тип расписания к допустимому значению Civitai. */
function normalizeCivitaiScheduler(raw: string | undefined): string {
  const v = (raw || "").trim().toLowerCase();
  return (CIVITAI_SCHEDULERS as readonly string[]).includes(v) ? v : "";
}

/** Базовое имя сэмплера A1111 → comfy `sampler_name` (для customComfy KSampler). */
const A1111_TO_COMFY_SAMPLER: Record<string, string> = {
  "euler a": "euler_ancestral", euler: "euler", lms: "lms", heun: "heun",
  dpm2: "dpm_2", "dpm2 a": "dpm_2_ancestral", "dpm++ 2s a": "dpmpp_2s_ancestral",
  "dpm++ 2m": "dpmpp_2m", "dpm++ sde": "dpmpp_sde", "dpm++ 2m sde": "dpmpp_2m_sde",
  "dpm++ 3m sde": "dpmpp_3m_sde", "dpm fast": "dpm_fast", "dpm adaptive": "dpm_adaptive",
  ddim: "ddim", plms: "euler", unipc: "uni_pc", lcm: "lcm",
};

/**
 * Переводит сэмплер+расписание A1111/Civitai в пару comfy `{sampler, scheduler}`
 * для customComfy-пути (IP-Adapter/gentest). Суффиксы «Karras»/«Exponential» в
 * имени сэмплера переносятся в comfy-scheduler. Пустой/неизвестный сэмплер →
 * undefined (KSampler возьмёт свои дефолты euler/normal).
 */
function a1111ToComfy(sampler: string, scheduler: string): { sampler?: string; scheduler?: string } {
  const s = (sampler || "").trim().toLowerCase();
  if (!s) return { scheduler: scheduler || undefined };
  let sched = normalizeCivitaiScheduler(scheduler);
  let base = s;
  for (const suf of ["karras", "exponential"]) {
    if (base.endsWith(` ${suf}`)) { base = base.slice(0, -(suf.length + 1)).trim(); if (!sched) sched = suf; }
  }
  return { sampler: A1111_TO_COMFY_SAMPLER[base], scheduler: sched || undefined };
}

/**
 * Базовое имя сэмплера A1111 → `sampleMethod` движка sdcpp (enum SdCppSampleMethod).
 * У sdcpp нет SDE-сэмплеров — берём ближайший многошаговый dpm++2m. Для LMS,
 * DPM fast/adaptive, PLMS, UniPC аналога нет → не задаём (дефолт Civitai).
 */
const A1111_TO_SDCPP_SAMPLER: Record<string, string> = {
  "euler a": "euler_a", euler: "euler", heun: "heun", dpm2: "dpm2", "dpm2 a": "dpm2",
  "dpm++ 2s a": "dpm++2s_a", "dpm++ 2m": "dpm++2m", "dpm++ sde": "dpm++2m",
  "dpm++ 2m sde": "dpm++2m", "dpm++ 3m sde": "dpm++2m", ddim: "ddim_trailing", lcm: "lcm",
};

/**
 * Переводит сэмплер+расписание A1111/Civitai в пару sdcpp `{sampleMethod, schedule}`.
 * Суффиксы «Karras»/«Exponential» в имени сэмплера переносятся в schedule.
 * Наши значения расписания (karras/exponential/simple/discrete/ays) входят в SdCppSchedule.
 */
function a1111ToSdCpp(sampler: string, scheduler: string): { sampleMethod?: string; schedule?: string } {
  let sched = normalizeCivitaiScheduler(scheduler);
  let base = (sampler || "").trim().toLowerCase();
  for (const suf of ["karras", "exponential"]) {
    if (base.endsWith(` ${suf}`)) { base = base.slice(0, -(suf.length + 1)).trim(); if (!sched) sched = suf; }
  }
  return { sampleMethod: base ? A1111_TO_SDCPP_SAMPLER[base] : undefined, schedule: sched || undefined };
}

/**
 * Приводит один элемент пула к актуальной форме, мигрируя легаси-данные.
 * Старая форма хранила сэмплер-подобное значение в поле `scheduler`
 * (обычно «EulerA») и не имела поля `sampler`. Новая форма: `sampler` —
 * имя A1111, `scheduler` — тип расписания. Для легаси-элементов сэмплер и
 * расписание считаются «не заданными» (поведение генерации не меняется).
 */
function migrateCivitaiConfig(m: CivitaiModelConfig): CivitaiModelConfig {
  const isNewShape = typeof (m as { sampler?: unknown }).sampler === "string";
  return {
    ...m,
    sampler: normalizeCivitaiSampler(isNewShape ? m.sampler : m.scheduler),
    scheduler: isNewShape ? normalizeCivitaiScheduler(m.scheduler) : "",
  };
}

/**
 * Дефолтные пулы чекпоинтов Civitai по стилям. Используются, если админ не
 * переопределил их через AppSetting `CIVITAI_MODELS` (см. resolveCivitaiModels).
 */
const DEFAULT_CIVITAI_MODELS: Record<string, CivitaiModelConfig[]> = {
  realism: [
    { air: "urn:air:sdxl:checkpoint:civitai:133005@1759168", base: "sdxl", width: 1024, height: 1536, steps: 30, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sdxl:checkpoint:civitai:152525@293240", base: "sdxl", width: 1024, height: 1536, steps: 30, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sd1:checkpoint:civitai:4201@245598", base: "sd1", width: 512, height: 768, steps: 30, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sd1:checkpoint:civitai:25694@143906", base: "sd1", width: 512, height: 768, steps: 30, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sdxl:checkpoint:civitai:277058@2514955", base: "sdxl", width: 1024, height: 1536, steps: 30, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sd1:checkpoint:civitai:15003@2681234", base: "sd1", width: 512, height: 768, steps: 30, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
  ],
  mistoon: [
    { air: "urn:air:sd1:checkpoint:civitai:24149@348981", base: "sd1", width: 512, height: 768, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sdxl:checkpoint:civitai:24149@1151831", base: "sdxl", width: 1024, height: 1536, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sdxl:checkpoint:civitai:376130@2173013", base: "sdxl", width: 1024, height: 1536, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sdxl:checkpoint:civitai:1518336@2750313", base: "sdxl", width: 1024, height: 1536, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sdxl:checkpoint:civitai:715287@2744564", base: "sdxl", width: 1024, height: 1536, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
  ],
  "wai-ill": [
    { air: "urn:air:sdxl:checkpoint:civitai:827184@1612720", base: "sdxl", width: 1024, height: 1536, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sdxl:checkpoint:civitai:827184@1183765", base: "sdxl", width: 1024, height: 1536, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
  ],
  furry: [
    { air: "urn:air:sdxl:checkpoint:civitai:3671@1876492", base: "sdxl", width: 1024, height: 1536, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sd1:checkpoint:civitai:34469@397050", base: "sd1", width: 512, height: 768, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sd1:checkpoint:civitai:3671@143769", base: "sd1", width: 512, height: 768, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sd1:checkpoint:civitai:166485@198146", base: "sd1", width: 512, height: 768, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
  ],  // 3D (Pixar/Blender/3DCG) — отдельно от аниме, чтобы стиль 3D не делил пул с Anime.
  "3d": [
    { air: "urn:air:sdxl:checkpoint:civitai:1448527@1637657", base: "sdxl", width: 1024, height: 1536, steps: 30, cfgScale: 6, sampler: "Euler a", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sdxl:checkpoint:civitai:1331249@1503014", base: "sdxl", width: 1024, height: 1536, steps: 35, cfgScale: 5, sampler: "DPM++ 3M SDE", scheduler: "", clipSkip: 2 },
    { air: "urn:air:sdxl:checkpoint:civitai:2688058@3018189", base: "sdxl", width: 1024, height: 1536, steps: 27, cfgScale: 3.5, sampler: "Euler a", scheduler: "", clipSkip: 2 },
  ],
  // 2D (мультяшная/плоская иллюстрация).
  "2d": [
    { air: "urn:air:sdxl:checkpoint:civitai:1570391@2329740", base: "sdxl", width: 1024, height: 1536, steps: 25, cfgScale: 5, sampler: "Euler a", scheduler: "", clipSkip: 2 },
    // Nova Anime XL v19 (376130@2940478) не используем: на Civitai даёт пересвеченные
    // постеризованные картинки с неоновыми контурами; берём проверенную ранее версию.
    { air: "urn:air:sdxl:checkpoint:civitai:376130@2173013", base: "sdxl", width: 1024, height: 1536, steps: 25, cfgScale: 7, sampler: "", scheduler: "", clipSkip: 2 },
  ],
};

/**
 * Разрешает актуальные пулы чекпоинтов Civitai: берёт дефолты и переопределяет
 * их по стилям из AppSetting `CIVITAI_MODELS` (JSON `Record<style, CivitaiModelConfig[]>`).
 * Переопределение идёт на уровне стиля: если стиль присутствует в настройке — его пул
 * заменяется целиком; отсутствующие стили остаются дефолтными. Некорректный JSON или
 * пустое значение → используются только дефолты (генерация не падает).
 */
function resolveCivitaiModels(settings: Record<string, string>): Record<string, CivitaiModelConfig[]> {
  const raw = settings.CIVITAI_MODELS;
  if (!raw || !raw.trim()) return DEFAULT_CIVITAI_MODELS;
  try {
    const parsed = JSON.parse(raw) as Record<string, CivitaiModelConfig[]>;
    const merged: Record<string, CivitaiModelConfig[]> = { ...DEFAULT_CIVITAI_MODELS };
    for (const [style, pool] of Object.entries(parsed)) {
      if (Array.isArray(pool) && pool.length > 0) merged[style] = pool.map(migrateCivitaiConfig);
    }
    return merged;
  } catch (err) {
    logger.warn({ err: String(err) }, "civitai_models_setting_parse_failed");
    return DEFAULT_CIVITAI_MODELS;
  }
}

/**
 * Возвращает конфиг чекпоинта Civitai по его AIR. Сначала ищет во всех пулах
 * (чтобы взять корректные base/dims/steps). Если AIR в пулах нет (пул изменился
 * с момента генерации аватара) — синтезирует конфиг, определяя базу по сегменту
 * ecosystem самого AIR (sd1, flux1, zimageturbo/zimagebase, grok; иначе SDXL). Так переиспользование чекпоинта
 * персонажа не ломается даже после правок пулов.
 */
function civitaiConfigForAir(air: string, models: Record<string, CivitaiModelConfig[]>): CivitaiModelConfig {
  for (const pool of Object.values(models)) {
    const found = pool.find((m) => m.air === air);
    if (found) return found;
  }
  return defaultCivitaiConfig(air, baseFromAir(air));
}

/**
 * Размеры изображения по соотношению сторон, масштабированные под базу Stable Diffusion.
 * SDXL рассчитан на ~1 Мпикс (база 1024), SD1 — на базу 512. Используется Civitai и AtlasCloud.
 * Если соотношение не задано — возвращает переданный fallback.
 * Примечание: все значения SDXL имеют обе стороны ≥768 и попадают в диапазон AtlasCloud (0.59–2.07 Мпикс).
 */
function sdDimsForAspect(
  base: string,
  aspectRatio: string | undefined,
  fallback: { width: number; height: number },
): { width: number; height: number } {
  if (!aspectRatio) return fallback;
  if (base === "krea2") return KREA2_DIMS[aspectRatio] || fallback;
  const sdxl: Record<string, { width: number; height: number }> = {
    "1:1": { width: 1024, height: 1024 },
    "4:5": { width: 1024, height: 1280 },
    "5:4": { width: 1280, height: 1024 },
    "9:16": { width: 768, height: 1344 },
    "16:9": { width: 1344, height: 768 },
  };
  const sd1: Record<string, { width: number; height: number }> = {
    "1:1": { width: 512, height: 512 },
    "4:5": { width: 512, height: 640 },
    "5:4": { width: 640, height: 512 },
    "9:16": { width: 512, height: 896 },
    "16:9": { width: 896, height: 512 },
  };
  const table = base === "sd1" ? sd1 : sdxl;
  return table[aspectRatio] || fallback;
}

/** Версии Grok Imagine на Civitai (modelVersionId → версия движка). v1.5 — только видео. */
const GROK_IMAGE_VERSIONS: Record<string, "v1.0" | "v2.0"> = { "2738377": "v1.0", "3225510": "v2.0" };

/** Наши соотношения сторон → ближайшие поддерживаемые Grok. Без аспекта — портрет 2:3. */
const GROK_ASPECTS: Record<string, string> = { "1:1": "1:1", "4:5": "3:4", "5:4": "4:3", "9:16": "9:16", "16:9": "16:9" };

/**
 * Строит тело workflow для не-SD баз (Flux.1 / Z Image / Grok) — в том же
 * формате, что собирает сам сайт Civitai (src/server/services/orchestrator/ecosystems).
 */
function buildCivitaiNonSdStep(p: {
  model: CivitaiModelConfig;
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  width: number;
  height: number;
  seed?: number;
  initImageUrl?: string;
  denoise?: number;
  referenceImageUrl?: string;
}): { steps: Array<Record<string, unknown>> } {
  const { model, prompt, negativePrompt, aspectRatio, width, height, seed, initImageUrl, denoise, referenceImageUrl } = p;
  const versionId = model.air.match(/@(\d+)$/)?.[1] || "";

  if (model.base === "grok") {
    // Grok не принимает negative/seed/steps/размеры — только промпт и аспект.
    // Внешность держим референсом: фото img2img или аватар персонажа → editImage.
    const version = GROK_IMAGE_VERSIONS[versionId];
    const sourceImage = initImageUrl || referenceImageUrl;
    if (!version) throw new Error(`Неизвестная версия Grok Imagine (${versionId}) — нужна версия для картинок (v1.0/v2.0)`);
    return {
      steps: [{
        $type: "imageGen",
        input: {
          engine: "grok",
          version,
          prompt,
          quantity: 1,
          aspectRatio: (aspectRatio && GROK_ASPECTS[aspectRatio]) || "2:3",
          ...(sourceImage ? { operation: "editImage", images: [sourceImage] } : { operation: "createImage" }),
        },
      }],
    };
  }

  if (model.base === "krea2") {
    const isEdit = !!initImageUrl;
    const size = versionId === KREA2_VERSIONS.medium ? "medium" : versionId === KREA2_VERSIONS.large ? "large" : undefined;
    if (size) {
      // FAL-тиры: только промпт/аспект/seed (без negative, steps, cfg, LoRA и edit).
      if (isEdit) throw new Error(`Krea 2 ${size}: img2img не поддерживается — нужна версия Raw или Turbo`);
      return {
        steps: [{
          $type: "imageGen",
          input: {
            engine: "fal",
            model: "krea2",
            operation: "createImage",
            prompt,
            aspectRatio: (aspectRatio && KREA2_FAL_ASPECTS[aspectRatio]) || "2:3",
            size,
            ...(typeof seed === "number" ? { seed } : {}),
            quantity: 1,
          },
        }],
      };
    }
    const isTurbo = versionId === KREA2_VERSIONS.turbo;
    const isOfficial = isTurbo || versionId === KREA2_VERSIONS.raw;
    // Turbo ограничен 15 шагами и cfg ≤ 2; тюны сообщества идут через raw-сборку.
    const steps = isTurbo ? Math.min(model.steps || 8, 15) : (model.steps || 30);
    const cfgScale = isTurbo ? Math.min(model.cfgScale || 1, 2) : (model.cfgScale || 3.5);
    return {
      steps: [{
        $type: "imageGen",
        input: {
          engine: "comfy",
          ecosystem: "krea2",
          // edit — отдельная comfy-сборка: веса базы передаются AIR'ом в diffusionModel.
          model: isEdit ? "edit" : isTurbo ? "turbo" : "raw",
          operation: isEdit ? "editImage" : "createImage",
          ...(isEdit || !isOfficial ? { diffusionModel: model.air } : {}),
          ...(isEdit ? { images: [initImageUrl] } : {}),
          prompt,
          ...(negativePrompt ? { negativePrompt } : {}),
          width,
          height,
          cfgScale,
          steps,
          sampler: "euler",
          scheduler: "simple",
          ...(typeof seed === "number" ? { seed } : {}),
          quantity: 1,
        },
      }],
    };
  }

  if (model.base === "anima") {
    if (initImageUrl) throw new Error("Anima: img2img не поддерживается Civitai — только генерация с нуля");
    const isTurbo = versionId === ANIMA_TURBO_VERSION;
    const comfy = a1111ToComfy(model.sampler, model.scheduler);
    // Comfy-имена сэмплеров приходят и напрямую (например «er_sde») — принимаем как есть.
    const rawSampler = (model.sampler || "").trim().toLowerCase();
    const sampler = ANIMA_SAMPLERS.includes(rawSampler) ? rawSampler
      : comfy.sampler && ANIMA_SAMPLERS.includes(comfy.sampler) ? comfy.sampler : "euler_ancestral";
    const scheduler = comfy.scheduler && ANIMA_SCHEDULERS.includes(comfy.scheduler) ? comfy.scheduler : "simple";
    return {
      steps: [{
        $type: "imageGen",
        input: {
          engine: "comfy",
          ecosystem: "anima",
          operation: "createImage",
          diffusionModel: model.air,
          prompt,
          ...(negativePrompt ? { negativePrompt } : {}),
          width,
          height,
          cfgScale: isTurbo ? Math.min(model.cfgScale || 1, 2) : (model.cfgScale || 7),
          steps: isTurbo ? Math.min(model.steps || 8, 15) : (model.steps || 25),
          sampler,
          scheduler,
          ...(typeof seed === "number" ? { seed } : {}),
          quantity: 1,
        },
      }],
    };
  }

  if (model.base === "zimage") {
    const eco = (model.air.match(/^urn:air:([^:]+):/i)?.[1] || "").toLowerCase();
    const comfy = a1111ToComfy(model.sampler, model.scheduler);
    const comfySchedulers = ["normal", "karras", "exponential", "sgm_uniform", "simple", "ddim_uniform", "beta"];
    return {
      steps: [{
        $type: "imageGen",
        input: {
          engine: "comfy",
          ecosystem: "zImage",
          model: eco === "zimagebase" ? "base" : "turbo",
          diffuserModel: model.air,
          operation: "createImage",
          prompt,
          ...(negativePrompt ? { negativePrompt } : {}),
          width,
          height,
          cfgScale: model.cfgScale || 1,
          steps: model.steps || 9,
          sampler: comfy.sampler || "euler",
          scheduler: comfy.scheduler && comfySchedulers.includes(comfy.scheduler) ? comfy.scheduler : "simple",
          quantity: 1,
          ...(typeof seed === "number" ? { seed } : {}),
        },
      }],
    };
  }

  // flux1: классический textToImage с AIR (negative prompt Flux игнорирует; seed обязателен).
  // img2img — через sourceImage (опечатка «Strenght» — так поле названо в API).
  return {
    steps: [{
      $type: "textToImage",
      input: {
        model: model.air,
        prompt,
        width,
        height,
        steps: model.steps || 28,
        cfgScale: model.cfgScale || 3.5,
        seed: typeof seed === "number" ? seed : Math.floor(Math.random() * 2_147_483_647),
        quantity: 1,
        batchSize: 1,
        ...(initImageUrl ? { sourceImage: initImageUrl, sourceImageDenoiseStrenght: denoise ?? 0.65 } : {}),
      },
    }],
  };
}

/** Параметры запроса генерации Civitai (без токена и дедлайна — они нужны только для отправки). */
type CivitaiImageRequestParams = Omit<Parameters<typeof generateImageCivitai>[0], "apiToken" | "deadline">;

/**
 * Собирает тело воркфлоу Civitai: выбирает чекпоинт, размеры и шаг генерации.
 * Используется и для генерации, и для оценки стоимости (whatif) — поэтому
 * оценка считается ровно по тому запросу, который уйдёт при генерации.
 */
function buildCivitaiImageRequest(params: CivitaiImageRequestParams): {
  model: CivitaiModelConfig;
  prompt: string;
  width: number;
  height: number;
  requestBody: unknown;
} {
  const { generationStyle, negativePrompt, aspectRatio, initImageUrl, denoise, referenceImageUrl, sfwPrompt, seed, modelAir, models } = params;

  // Если передан конкретный AIR — берём именно его (совпадение с аватаром);
  // иначе случайный чекпоинт из пула стиля (как при первичной генерации аватара).
  const model = modelAir
    ? civitaiConfigForAir(modelAir, models)
    : (() => {
        const pool = activeCivitaiPool(models[generationStyle]);
        if (!pool.length) throw new Error(`No Civitai models configured for style: ${generationStyle}`);
        return pool[Math.floor(Math.random() * pool.length)];
      })();
  const { width: w, height: h } = params.dims ?? sdDimsForAspect(model.base, aspectRatio, { width: model.width, height: model.height });
  const steps = params.steps ?? model.steps;
  const prompt = model.base === "grok" && sfwPrompt ? sfwPrompt : params.prompt;

  const isImg2Img = !!initImageUrl;
  if (isImg2Img && (model.base === "zimage" || model.base === "anima")) {
    throw new Error(`Civitai img2img не поддерживается для базы ${model.base}`);
  }
  const sdcpp = a1111ToSdCpp(model.sampler, model.scheduler);
  if (isSdBase(model.base) && model.sampler && !sdcpp.sampleMethod) {
    logger.warn({ air: model.air, sampler: model.sampler }, "civitai_sampler_unsupported_by_sdcpp");
  }
  const requestBody = isSdBase(model.base) ? {
    steps: [{
      $type: "imageGen",
      input: {
        engine: "sdcpp",
        ecosystem: model.base === "sd1" ? "sd1" : "sdxl",
        // img2img по схеме Sd1/SdxlVariantImageGenInput: operation "createVariant",
        // исходник — строкой в `image`, сила изменения — `strength` (0..1).
        ...(isImg2Img
          ? { operation: "createVariant", image: initImageUrl, strength: denoise ?? 0.65 }
          : { operation: "createImage" }),
        model: model.air,
        prompt,
        negativePrompt: negativePrompt || "worst quality, low quality, blurry, deformed",
        width: w,
        height: h,
        cfgScale: model.cfgScale,
        steps,
        clipSkip: model.clipSkip,
        // Сэмплер/расписание — в полях sdcpp (sampleMethod/schedule), только если
        // заданы явно; иначе Civitai берёт свой дефолт.
        ...(sdcpp.sampleMethod ? { sampleMethod: sdcpp.sampleMethod } : {}),
        ...(sdcpp.schedule ? { schedule: sdcpp.schedule } : {}),
        quantity: 1,
        // Фиксируем seed, если пришёл сверху (сохранение внешности персонажа).
        ...(typeof seed === "number" ? { seed } : {}),
      },
    }],
  } : buildCivitaiNonSdStep({ model, prompt, negativePrompt, aspectRatio, width: w, height: h, seed, initImageUrl, denoise, referenceImageUrl });

  logger.info({ air: model.air, generationStyle, ecosystem: model.base, width: w, height: h, sampleMethod: sdcpp.sampleMethod, schedule: sdcpp.schedule, cfgScale: model.cfgScale, steps, img2img: isImg2Img, denoise: isImg2Img ? (denoise ?? 0.65) : undefined }, "civitai_image_request");
  return { model, prompt, width: w, height: h, requestBody };
}

/** Короткая выжимка тела ошибки Civitai для текста исключения (detail/message/errors или сырой текст). */
function civitaiErrText(body: string): string {
  let text = body;
  try {
    const j = JSON.parse(body) as Record<string, unknown>;
    const pick = j.detail ?? j.message ?? j.title ?? j.errors ?? j.error;
    if (pick != null) text = typeof pick === "string" ? pick : JSON.stringify(pick);
  } catch {
    /* не JSON */
  }
  text = text.replace(/\s+/g, " ").trim().slice(0, 300);
  return text ? `: ${text}` : "";
}

async function generateImageCivitai(params: {
  apiToken: string;
  generationStyle: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  /**
   * Если задан — генерация идёт в режиме img2img на том же чекпоинте стиля:
   * исходное фото передаётся как `images: [{ url }]`, сила изменения — `denoise`.
   * Так результат сохраняет внешность персонажа И его стиль (в отличие от
   * ModelsLab img2img, который работает только на своих realistic-vision и т.п.).
   */
  initImageUrl?: string;
  /** Сила денойза для img2img (0..1). Ниже — ближе к оригиналу, выше — больше меняет позу. */
  denoise?: number;
  /** Аватар персонажа как референс внешности (только Grok → editImage). */
  referenceImageUrl?: string;
  /** Промпт с SFW-тегами — подменяет `prompt` для Grok (модерация xAI не пропускает NSFW). */
  sfwPrompt?: string;
  /** Seed генерации; если задан — фиксирует результат для воспроизводимости. */
  seed?: number;
  /**
   * Точный чекпоинт (AIR), которым нужно генерировать. Если задан — используется
   * именно он (а не случайный из пула стиля). КРИТИЧНО для совпадения: аватар и
   * последующие картинки персонажа должны идти на ОДНОМ чекпоинте, иначе стиль и
   * внешность расходятся, а seed теряет смысл (seed воспроизводит только в рамках
   * того же чекпоинта).
   */
  modelAir?: string;
  /** Актуальные пулы чекпоинтов по стилям (resolveCivitaiModels). */
  models: Record<string, CivitaiModelConfig[]>;
  /** Явные размеры кадра (hires-проход) — перекрывают размеры по aspectRatio. */
  dims?: { width: number; height: number };
  /** Явное число шагов (hires-проход) — перекрывает шаги чекпоинта. */
  steps?: number;
  /** Дедлайн (epoch ms) для необязательных проходов: по истечении — отмена и ошибка. */
  deadline?: number;
}): Promise<{ url: string; model: string; prompt: string; base: CivitaiBase; width: number; height: number }> {
  const { apiToken } = params;
  const { model, prompt, width: w, height: h, requestBody } = buildCivitaiImageRequest(params);

  const { deadline } = params;
  const response = await fetch(`https://orchestration.civitai.com/v2/consumer/workflows?wait=${civitaiSubmitWait(deadline)}&allowMatureContent=true`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiToken}`,
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errBody = await response.text();
    // data URL (инлайн-фото персонажа) в лог не тащим — там мегабайты base64.
    const loggableBody = JSON.stringify(requestBody).replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/g, "data:image/…(inline)");
    logger.error({ status: response.status, body: errBody, requestBody: loggableBody }, "civitai_api_error");
    // Тело ответа Civitai (напр. отказ их модерации промпта) — в текст ошибки,
    // чтобы в уведомлении было видно, что отказала нейросеть, а не наш фильтр.
    throw new Error(`Civitai Orchestration API error: ${response.status}${civitaiErrText(errBody)} [AIR ${model.air}]`);
  }

  type CivitaiWorkflow = {
    id?: string;
    status?: string;
    steps?: Array<{
      $type?: string;
      status?: string;
      output?: {
        images?: Array<{ id?: string; url?: string; available?: boolean }>;
        errors?: string[] | null;
      };
    }>;
  };

  /** Причина отказа из ответа Civitai (напр. модерация xAI) — для текста ошибки. */
  const failReason = (r: CivitaiWorkflow): string => {
    const errs = (r.steps || []).flatMap((st) => st.output?.errors || []).filter(Boolean);
    return `${errs.length ? `: ${errs.join("; ")}` : ""} [AIR ${model.air}]`;
  };

  let result = await response.json() as CivitaiWorkflow;
  logger.info({ status: result.status, stepsCount: result.steps?.length }, "civitai_response");

  const extractImageUrl = (r: CivitaiWorkflow): string | undefined => {
    const img = r.steps?.[0]?.output?.images?.[0];
    if (img?.url && img.available !== false) return img.url;
    return undefined;
  };

  if (result.status === "succeeded" || result.status === "completed") {
    const imageUrl = extractImageUrl(result);
    if (imageUrl) return { url: imageUrl, model: model.air, prompt, base: model.base, width: w, height: h };
  }

  // Промежуточные статусы WorkflowStatus: unassigned/preparing (загрузка модели
  // на воркер — частое дело у холодных чекпоинтов), scheduled, processing.
  // Терминальные неуспешные: failed/expired/canceled.
  const PENDING_STATUSES = ["unassigned", "preparing", "scheduled", "processing"];
  const FAILED_STATUSES = ["failed", "expired", "canceled"];

  if (result.status && PENDING_STATUSES.includes(result.status) && result.id) {
    const workflowId = result.id;
    const maxAttempts = 30;
    for (let i = 0; i < maxAttempts && (!deadline || Date.now() < deadline); i++) {
      await new Promise((r) => setTimeout(r, 5000));
      const pollRes = await fetch(`https://orchestration.civitai.com/v2/consumer/workflows/${workflowId}`, {
        headers: { Authorization: `Bearer ${apiToken}` },
      });
      if (!pollRes.ok) {
        logger.warn({ status: pollRes.status, attempt: i }, "civitai_poll_error");
        continue;
      }
      result = await pollRes.json() as CivitaiWorkflow;
      logger.info({ status: result.status, attempt: i }, "civitai_poll");

      if (result.status === "succeeded" || result.status === "completed") {
        const imageUrl = extractImageUrl(result);
        if (imageUrl) return { url: imageUrl, model: model.air, prompt, base: model.base, width: w, height: h };
      }
      if (result.status && FAILED_STATUSES.includes(result.status)) {
        logger.error({ result }, "civitai_step_failed");
        throw new Error(`Civitai image generation ${result.status}${failReason(result)}`);
      }
    }
    await cancelCivitaiWorkflow(apiToken, workflowId);
    throw new Error(`Civitai image generation timed out after polling (status ${result.status ?? "?"}) [AIR ${model.air}]`);
  }

  const stepStatus = result.steps?.[0]?.status;
  if (stepStatus === "failed") {
    logger.error({ result }, "civitai_step_failed");
    throw new Error(`Civitai image generation step failed${failReason(result)}`);
  }

  logger.error({ result }, "civitai_unexpected_response");
  throw new Error(`Civitai image generation: no image URL in response${failReason(result)}`);
}

// ─── Постобработка результатов Civitai: апскейл и hires-fix ──────────────────
// Настройки (AppSetting, все опциональны):
//   CIVITAI_UPSCALE_ENABLED — "false" выключает апскейл результатов (по умолчанию вкл.);
//   CIVITAI_UPSCALE_FACTOR  — итоговый множитель к исходному размеру, 1..4 (по умолчанию 2):
//                             апскейлер даёт 4×, затем ужимаем sharp'ом до нужного;
//   CIVITAI_UPSCALE_MAX_SIDE — потолок длинной стороны результата (по умолчанию 2688);
//   CIVITAI_UPSCALER_AIR    — AIR модели апскейлера (по умолчанию 4x-Remacri);
//   HIRES_SCALE / HIRES_DENOISE / HIRES_STEPS — параметры hires-прохода аватара.

/** 4x-Remacri — дефолтный апскейлер Civitai, хорош для фото и реализма. */
const DEFAULT_UPSCALER_AIR = "urn:air:other:upscaler:civitai:147759@164821";
/** Лимит стороны для SD1/SDXL (sdcpp): 2048, кратно 16. */
const SD_MAX_SIDE = 2048;
/**
 * Апскейлер Civitai отклоняет крупные исходники («Source image dimensions exceed
 * maximum allowed resolution of 4098 pixels»): Grok 1664×2496 не проходит,
 * SDXL 1024×1536 — проходит. Такие картинки и так достаточно крупные — не апскейлим.
 */
const UPSCALER_MAX_SOURCE_SIDE = 2048;

/**
 * Параметр `wait` (сек, 0..60) для submit воркфлоу с учётом дедлайна: submit
 * блокирует соединение до `wait` секунд, и без учёта дедлайна съедал бюджет.
 */
function civitaiSubmitWait(deadline?: number): number {
  if (!deadline) return 60;
  return Math.max(0, Math.min(60, Math.floor((deadline - Date.now()) / 1000)));
}

/**
 * Отменяет брошенный воркфлоу (PUT status=canceled), чтобы он не доделывался
 * и не списывал Buzz после того, как мы перестали ждать. Ошибки игнорируем.
 */
async function cancelCivitaiWorkflow(apiToken: string, workflowId: string): Promise<void> {
  try {
    await fetch(`https://orchestration.civitai.com/v2/consumer/workflows/${workflowId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiToken}` },
      body: JSON.stringify({ status: "canceled" }),
    });
  } catch (err: any) {
    logger.warn({ workflowId, err: err?.message }, "civitai_workflow_cancel_failed");
  }
}

/**
 * Бюджет времени (мс) на необязательную постобработку (hires-fix + апскейл)
 * после готовой базовой картинки. Шаги с входной картинкой у Civitai могут
 * долго висеть в preparing — без бюджета запрос шёл 4–5 мин и автогенерация
 * (ждёт ~200 с) считала его ошибкой. Настройка CIVITAI_POSTPROCESS_BUDGET_SEC.
 */
/** Общий бюджет основной генерации Civitai с повторами и откатом (мс). Вместе с
 *  постобработкой (CIVITAI_POSTPROCESS_BUDGET_SEC, деф. 60с) укладывается в ~300с,
 *  которые воркер ждёт ответа AI-сервиса. */
const CIVITAI_GEN_BUDGET_MS = 220_000;
/** Потолок одной попытки (мс): зависшая в очереди задача не съедает весь бюджет,
 *  и остаётся время на другую модель. */
const CIVITAI_ATTEMPT_MS = 120_000;

/**
 * Временная ошибка Civitai, после которой есть смысл повторить или взять другую
 * модель: 5xx/429 при отправке, нет воркеров под модель («No provider supports
 * this job»), зависание в очереди, сбой шага. Баланс — не временная ошибка.
 */
function isTransientCivitaiError(msg: string): boolean {
  if (isInsufficientBalance(0, msg)) return false;
  return /Orchestration API error: (5\d\d|429)|No provider supports|timed out|expired|canceled|step failed|generation failed/i.test(msg);
}

/**
 * generateImageCivitai с повторами и откатом на другую модель пула.
 *  - 5xx/429 при отправке → один повтор на той же модели через 5с;
 *  - нет воркеров / зависание в очереди → сразу к следующей модели (та же
 *    модель всё ещё недоступна);
 *  - allowFallback=false (чекпоинт закреплён за персонажем — чат, generation)
 *    → только повтор на той же модели: другая модель изменит внешность.
 * Модели для отката — другие AIR из пула того же стиля, до 2 штук, в случайном порядке.
 */
async function generateImageCivitaiResilient(
  params: Parameters<typeof generateImageCivitai>[0],
  opts: { allowFallback: boolean },
): ReturnType<typeof generateImageCivitai> {
  const pool = activeCivitaiPool(params.models[params.generationStyle]);
  const shuffled = [...pool].sort(() => Math.random() - 0.5).map((m) => m.air);
  const primary = params.modelAir ?? shuffled[0];
  // Нет ни закреплённого AIR, ни пула — пусть generateImageCivitai сам выдаст понятную ошибку.
  if (!primary) return generateImageCivitai(params);
  const candidates = opts.allowFallback
    ? [primary, ...shuffled.filter((a) => a !== primary).slice(0, 2)]
    : [primary];

  const budgetEnd = Date.now() + CIVITAI_GEN_BUDGET_MS;
  let lastErr: unknown;
  for (let mi = 0; mi < candidates.length; mi++) {
    const air = candidates[mi];
    for (let attempt = 0; attempt < 2; attempt++) {
      if (Date.now() >= budgetEnd - CIVITAI_MIN_STEP_MS) throw lastErr ?? new Error("Civitai generation budget exhausted");
      try {
        const result = await generateImageCivitai({
          ...params,
          modelAir: air,
          deadline: Math.min(budgetEnd, Date.now() + CIVITAI_ATTEMPT_MS),
        });
        if (mi > 0 || attempt > 0) logger.info({ air, attempt, fallback: mi > 0 }, "civitai_retry_succeeded");
        return result;
      } catch (err: any) {
        lastErr = err;
        const msg = String(err?.message ?? err);
        if (!isTransientCivitaiError(msg)) throw err;
        const noCapacity = /No provider supports|timed out|expired/i.test(msg);
        const next = noCapacity || attempt === 1 ? candidates[mi + 1] : air;
        logger.warn({ air, attempt, err: msg, next: next ?? null }, "civitai_retry");
        if (noCapacity) break;
        if (attempt === 0) await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }
  throw lastErr;
}

function civitaiPostprocessDeadline(settings: Record<string, string>): number {
  const sec = Number(settings.CIVITAI_POSTPROCESS_BUDGET_SEC) || 60;
  return Date.now() + sec * 1000;
}

/** Меньше этого остатка бюджета (мс) новый шаг постобработки не запускаем. */
const CIVITAI_MIN_STEP_MS = 15_000;

/**
 * Апскейл картинки шагом `imageUpscaler` Orchestration API. Возвращает URL блоба.
 * Цена — ~4 Buzz за 1 Мп исходника (4x-модель, 1 проход).
 */
async function upscaleImageCivitai(apiToken: string, imageUrl: string, modelAir: string, deadline?: number): Promise<string> {
  type UpscaleWorkflow = {
    id?: string;
    status?: string;
    steps?: Array<{
      status?: string;
      output?: { blob?: { url?: string; available?: boolean }; errors?: string[] | null };
    }>;
  };
  if (deadline && deadline - Date.now() < CIVITAI_MIN_STEP_MS) throw new Error("Civitai upscaler skipped: no time budget left");
  // allowMatureContent обязателен: без него воркфлоу с NSFW-исходником
  // придерживается ограничением на mature-контент (висел в preparing до таймаута).
  const response = await fetch(`https://orchestration.civitai.com/v2/consumer/workflows?wait=${civitaiSubmitWait(deadline)}&allowMatureContent=true`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiToken}` },
    body: JSON.stringify({
      steps: [{ $type: "imageUpscaler", input: { image: imageUrl, model: modelAir, numberOfRepeats: 1 } }],
    }),
  });
  if (!response.ok) {
    throw new Error(`Civitai upscaler API error: ${response.status} ${await response.text()}`);
  }
  let wf = await response.json() as UpscaleWorkflow;
  const blobUrl = (r: UpscaleWorkflow): string | undefined => {
    const blob = r.steps?.[0]?.output?.blob;
    return blob?.url && blob.available !== false ? blob.url : undefined;
  };
  for (let attempt = 0; attempt < 24 && (!deadline || Date.now() < deadline); attempt++) {
    const url = blobUrl(wf);
    if (url && (wf.status === "succeeded" || wf.status === "completed")) return url;
    if (wf.status === "failed" || wf.status === "canceled" || wf.steps?.[0]?.status === "failed") {
      const errs = (wf.steps || []).flatMap((st) => st.output?.errors || []).filter(Boolean);
      throw new Error(`Civitai upscaler failed${errs.length ? `: ${errs.join("; ")}` : ""}`);
    }
    if (!wf.id) break;
    await new Promise((r) => setTimeout(r, 5000));
    const pollRes = await fetch(`https://orchestration.civitai.com/v2/consumer/workflows/${wf.id}`, {
      headers: { Authorization: `Bearer ${apiToken}` },
    });
    if (!pollRes.ok) continue;
    wf = await pollRes.json() as UpscaleWorkflow;
  }
  if (wf.id) await cancelCivitaiWorkflow(apiToken, wf.id);
  throw new Error(`Civitai upscaler timed out (status ${wf.status ?? "?"})`);
}

/**
 * Внешний провайдер не скачает картинку по внутреннему адресу docker-сети
 * (presigned URL на http://minio:9000 в dev/стейдже) — Civitai отвечал
 * «Input image failed to download from URL» / 500. AI-сервис в той же сети, поэтому
 * скачиваем сам и передаём data URL (JPEG, сторона ≤ 2048). Публичные URL не трогаем.
 */
async function inlineInternalImage(url: string | undefined): Promise<string | undefined> {
  if (!url || url.startsWith("data:")) return url;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return url;
  }
  const internal = host === "localhost" || host === "127.0.0.1" || !host.includes(".");
  if (!internal) return url;
  try {
    const jpeg = await sharp(await downloadImage(url))
      .rotate()
      .resize(SD_MAX_SIDE, SD_MAX_SIDE, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer();
    logger.info({ host, bytes: jpeg.length }, "internal_image_inlined");
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  } catch (err: any) {
    logger.warn({ host, err: err?.message }, "internal_image_inline_failed");
    return url;
  }
}

async function downloadImage(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`image download failed: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const IMAGE_FORMATS: Record<string, { contentType: string; ext: string }> = {
  jpeg: { contentType: "image/jpeg", ext: "jpg" },
  png: { contentType: "image/png", ext: "png" },
  webp: { contentType: "image/webp", ext: "webp" },
};

/**
 * Скачивает результат Civitai и сохраняет в S3. С `upscale` — прогоняет через
 * апскейлер (4×) и ужимает sharp'ом до CIVITAI_UPSCALE_FACTOR× от исходника
 * (по умолчанию 2×: 768×1344 → 1536×2688, а не 3072×5376), но не больше
 * CIVITAI_UPSCALE_MAX_SIDE по длинной стороне (1024×1536 → 1792×2688).
 * Уже крупные картинки (Grok 1664×2496) не апскейлим. Ошибка апскейла не
 * валит генерацию — сохраняем исходник. Тип файла — по реальному формату
 * (Civitai отдаёт JPEG; раньше всё сохранялось как .png/image/png).
 * Возвращает null, если S3 не настроен или загрузка не удалась — тогда вызывающий
 * отдаёт временный URL Civitai, как раньше.
 */
async function storeCivitaiImage(
  apiToken: string,
  sourceUrl: string,
  settings: Record<string, string>,
  opts: { upscale: boolean; log: Record<string, unknown>; deadline?: number },
): Promise<{ url: string; width?: number; height?: number } | null> {
  const s3 = createS3Client();
  if (!s3) return null;
  try {
    const original = await downloadImage(sourceUrl);
    const meta = await sharp(original).metadata();
    let body = original;
    let format = IMAGE_FORMATS[meta.format ?? ""] ?? IMAGE_FORMATS.png;
    let width = meta.width;
    let height = meta.height;

    const factor = Math.min(4, Math.max(1, Number(settings.CIVITAI_UPSCALE_FACTOR) || 2));
    const maxSide = Number(settings.CIVITAI_UPSCALE_MAX_SIDE) || 2688;
    const srcSide = Math.max(meta.width ?? 0, meta.height ?? 0);
    // Итоговый масштаб: factor×, но длинная сторона не больше maxSide.
    const scale = srcSide ? Math.min(factor, maxSide / srcSide) : 1;
    if (
      opts.upscale && settings.CIVITAI_UPSCALE_ENABLED !== "false" && meta.width && meta.height &&
      scale > 1.05 && srcSide <= UPSCALER_MAX_SOURCE_SIDE
    ) {
      try {
        const upscaledUrl = await upscaleImageCivitai(
          apiToken, sourceUrl, settings.CIVITAI_UPSCALER_AIR || DEFAULT_UPSCALER_AIR,
          opts.deadline ?? civitaiPostprocessDeadline(settings),
        );
        const upscaled = await downloadImage(upscaledUrl);
        const { data, info } = await sharp(upscaled)
          .resize(Math.round(meta.width * scale), Math.round(meta.height * scale), { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 92, mozjpeg: true })
          .toBuffer({ resolveWithObject: true });
        body = data;
        format = IMAGE_FORMATS.jpeg;
        width = info.width;
        height = info.height;
      } catch (err: any) {
        logger.warn({ ...opts.log, err: err?.message }, "civitai_upscale_failed_store_original");
      }
    }

    const key = `images/${randomUUID()}.${format.ext}`;
    const url = await uploadToS3(s3, env.S3_BUCKET || "media", key, body, format.contentType);
    logger.info({ ...opts.log, key, width, height, upscaled: body !== original }, "civitai_image_uploaded_to_s3");
    return { url, width, height };
  } catch (err: any) {
    logger.warn({ ...opts.log, err: err?.message }, "civitai_image_store_failed");
    return null;
  }
}

/**
 * Размеры hires-прохода: исходник × scale, с ограничением стороны 2048 и кратностью 16.
 */
function hiresDims(width: number, height: number, scale: number): { width: number; height: number } {
  const k = Math.min(scale, SD_MAX_SIDE / Math.max(width, height));
  return {
    width: Math.floor((width * k) / 16) * 16,
    height: Math.floor((height * k) / 16) * 16,
  };
}

/**
 * Hires-fix для SD1/SDXL: базовую картинку (~1 Мп) апскейлим и прогоняем через
 * img2img на ТОМ ЖЕ чекпоинте и seed в большем разрешении с малой силой изменения.
 * Модель дорисовывает реальные детали (кожа, глаза, волосы, руки), композиция и
 * внешность сохраняются. SDXL ×1.5 (768×1344 → 1152×2016), SD1 ×2 (512×896 → 1024×1792).
 * Используется для аватара на /create — он исходник для всех фото персонажа.
 */
async function hiresFixCivitai(params: {
  apiToken: string;
  base: { url: string; model: string; base: CivitaiBase; width: number; height: number };
  prompt: string;
  negativePrompt?: string;
  generationStyle: string;
  seed?: number;
  models: Record<string, CivitaiModelConfig[]>;
  settings: Record<string, string>;
  /** Общий дедлайн постобработки (civitaiPostprocessDeadline). */
  deadline: number;
}): Promise<Awaited<ReturnType<typeof generateImageCivitai>>> {
  const { apiToken, base, settings, deadline } = params;
  const scale = Number(settings.HIRES_SCALE) || (base.base === "sd1" ? 2 : 1.5);
  const dims = hiresDims(base.width, base.height, scale);
  const denoise = Number(settings.HIRES_DENOISE) || 0.35;
  const steps = Number(settings.HIRES_STEPS) || undefined;

  // Источник для второго прохода — апскейл (чётче, чем простое растяжение внутри
  // sdcpp). Не вышло — отдаём базовую картинку: Civitai растянет её сам.
  // Апскейлу — не больше трети оставшегося бюджета, основное время — самому проходу.
  let source = base.url;
  try {
    const upscaleDeadline = Date.now() + Math.floor((deadline - Date.now()) / 3);
    source = await upscaleImageCivitai(apiToken, base.url, settings.CIVITAI_UPSCALER_AIR || DEFAULT_UPSCALER_AIR, upscaleDeadline);
  } catch (err: any) {
    logger.warn({ err: err?.message }, "hires_upscale_failed_use_base");
  }

  logger.info({ air: base.model, from: `${base.width}x${base.height}`, to: `${dims.width}x${dims.height}`, denoise }, "civitai_hires_fix");
  const pass = (initImageUrl: string) => generateImageCivitai({
    apiToken,
    generationStyle: params.generationStyle,
    prompt: params.prompt,
    negativePrompt: params.negativePrompt,
    initImageUrl,
    denoise,
    seed: params.seed,
    modelAir: base.model,
    models: params.models,
    dims,
    steps,
    deadline,
  });
  if (deadline - Date.now() < CIVITAI_MIN_STEP_MS) throw new Error("Civitai hires-fix skipped: no time budget left");
  try {
    return await pass(source);
  } catch (err) {
    // 4×-апскейл (~16 Мп) мог не пройти как исходник — повторяем с базовой картинкой.
    if (source === base.url || deadline - Date.now() < CIVITAI_MIN_STEP_MS) throw err;
    logger.warn({ err: (err as Error)?.message }, "hires_pass_failed_retry_with_base");
    return pass(base.url);
  }
}

// ─── Civitai comfy-workflow (Фаза 1: IP-Adapter identity) ──────────────────────
// ЭКСПЕРИМЕНТ. Генерация через шаг $type:"comfy" с ComfyUI-графом (API-format) —
// единственный путь к IP-Adapter/ControlNet (imageGen их не поддерживает).
// Граф — первый драфт; имена нод и приём AIR в comfy Civitai требуют проверки
// живыми запросами (admin → Civitai Lab). Включается настройкой COMFY_ENABLED
// и наличием ipAdapterImageUrl в запросе; обычный путь остаётся на imageGen.

interface ComfyIpAdapter {
  imageUrl: string;
  preset: string;
  weight: number;
  /** Явные модели (split-loader). Если заданы обе — грузим IPAdapterModelLoader +
   *  CLIPVisionLoader (модели приходят из resources как AIR), иначе — auto
   *  IPAdapterUnifiedLoader (который в песочнице Civitai НЕ находит clip_vision). */
  modelAir?: string;
  clipVisionAir?: string;
}

/**
 * Строит ComfyUI-граф (API-format) txt2img, опц. с IP-Adapter identity-веткой.
 * IP-Adapter — через IPAdapterUnifiedLoader (сам подтягивает IP-Adapter + CLIP-Vision
 * по пресету, база определяется по чекпоинту) + ноду IPAdapter. Подтверждено рабочим
 * в Civitai comfy (Фаза 1). Чекпоинт должен быть generation-enabled на Civitai.
 */
function buildComfyWorkflow(p: {
  checkpointAir: string;
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  seed: number;
  sampler?: string;
  scheduler?: string;
  ipAdapter?: ComfyIpAdapter;
}): Record<string, unknown> {
  const g: Record<string, { class_type: string; inputs: Record<string, unknown> }> = {
    "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: p.checkpointAir } },
    "5": { class_type: "EmptyLatentImage", inputs: { width: p.width, height: p.height, batch_size: 1 } },
    "6": { class_type: "CLIPTextEncode", inputs: { text: p.prompt, clip: ["4", 1] } },
    "7": { class_type: "CLIPTextEncode", inputs: { text: p.negativePrompt, clip: ["4", 1] } },
    "3": {
      class_type: "KSampler",
      inputs: {
        seed: p.seed, steps: p.steps, cfg: p.cfgScale,
        sampler_name: p.sampler || "euler", scheduler: p.scheduler || "normal", denoise: 1,
        model: ["4", 0], positive: ["6", 0], negative: ["7", 0], latent_image: ["5", 0],
      },
    },
    "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    // SaveImage требует filename_prefix (иначе prompt validation fails).
    "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "ipadapter" } },
  };
  if (p.ipAdapter) {
    // art-venture LoadImageFromUrl: вход называется image (STRING с URL), НЕ url.
    g["12"] = { class_type: "LoadImageFromUrl", inputs: { image: p.ipAdapter.imageUrl } };
    if (p.ipAdapter.modelAir && p.ipAdapter.clipVisionAir) {
      // Split-loader: модели приходят из resources как AIR (в песочнице Civitai
      // UnifiedLoader НЕ может докачать clip_vision — "ClipVision model not found").
      g["10"] = { class_type: "IPAdapterModelLoader", inputs: { ipadapter_file: p.ipAdapter.modelAir } };
      g["11"] = { class_type: "CLIPVisionLoader", inputs: { clip_name: p.ipAdapter.clipVisionAir } };
      g["13"] = {
        class_type: "IPAdapterAdvanced",
        inputs: {
          model: ["4", 0], ipadapter: ["10", 0], clip_vision: ["11", 0], image: ["12", 0],
          weight: p.ipAdapter.weight, weight_type: "standard", combine_embeds: "concat",
          start_at: 0, end_at: 1, embeds_scaling: "V only",
        },
      };
    } else {
      // Auto-режим (fallback): работает, только если clip_vision есть в образе.
      g["10"] = { class_type: "IPAdapterUnifiedLoader", inputs: { model: ["4", 0], preset: p.ipAdapter.preset } };
      g["13"] = {
        class_type: "IPAdapter",
        inputs: { model: ["10", 0], ipadapter: ["10", 1], image: ["12", 0], weight: p.ipAdapter.weight, weight_type: "standard", start_at: 0, end_at: 1 },
      };
    }
    (g["3"].inputs as Record<string, unknown>).model = ["13", 0];
  }
  return g;
}

/**
 * Кэш install-layer AIR-ов node-паков (в пределах процесса). Ключ — набор
 * bare-AIR-ов node-паков через запятую. Civitai требует объявлять в
 * customComfy.resources именно layer-AIR (`urn:air:comfy:nodepacklayer:…`),
 * который выдаёт шаг comfyNodepackSnapshot; он кэшируем (capture once, reuse).
 */
const nodepackLayerCache = new Map<string, string[]>();

/**
 * Резолвит layer-AIR-ы для набора node-паков: сначала шлёт шаг
 * `comfyNodepackSnapshot` (ставит паки на воркере и захватывает install-layer),
 * затем возвращает `results[].layerAir`. Результат кэшируется на процесс.
 */
async function snapshotNodepackLayers(params: { apiToken: string; nodepacks: string[] }): Promise<string[]> {
  const key = params.nodepacks.join(",");
  const cached = nodepackLayerCache.get(key);
  if (cached) return cached;

  const body = { steps: [{ $type: "comfyNodepackSnapshot", input: { nodepacks: params.nodepacks } }] };
  const response = await fetch("https://orchestration.civitai.com/v2/consumer/workflows?wait=0&allowMatureContent=true", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${params.apiToken}` },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const t = await response.text();
    logger.error({ status: response.status, body: t.slice(0, 700) }, "civitai_snapshot_api_error");
    throw new Error(`Civitai nodepack snapshot HTTP ${response.status}`);
  }
  const extractLayers = (r: any): string[] | undefined => {
    const results = r?.steps?.[0]?.output?.results as Array<{ layerAir?: string }> | undefined;
    const layers = results?.map((x) => x?.layerAir).filter((x): x is string => !!x);
    return layers && layers.length === params.nodepacks.length ? layers : undefined;
  };
  let result: any = await response.json();
  let layers = extractLayers(result);
  if (!layers && result?.id) {
    for (let i = 0; i < 90 && !layers; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      const pollRes = await fetch(`https://orchestration.civitai.com/v2/consumer/workflows/${result.id}`, {
        headers: { Authorization: `Bearer ${params.apiToken}` },
      });
      if (!pollRes.ok) continue;
      result = await pollRes.json();
      logger.info({ status: result?.status, attempt: i }, "civitai_snapshot_poll");
      layers = extractLayers(result);
      if (!layers && (result?.status === "failed" || result?.status === "cancelled" || result?.status === "canceled" || result?.status === "expired")) {
        logger.error({ status: result?.status, body: JSON.stringify(result).slice(0, 700) }, "civitai_snapshot_failed");
        throw new Error(`Civitai nodepack snapshot ${result?.status}`);
      }
    }
  }
  if (!layers) throw new Error("Civitai nodepack snapshot: no layerAir in response");
  nodepackLayerCache.set(key, layers);
  logger.info({ nodepacks: params.nodepacks, layers }, "civitai_snapshot_layers");
  return layers;
}

/**
 * Отправляет ПРОИЗВОЛЬНЫЙ ComfyUI-граф на Civitai Orchestration через шаг
 * `$type:"customComfy"` и поллит результат.
 *
 * ВАЖНО (почему раньше не работало): единственный путь запустить граф с кастомными
 * нодами (IPAdapter*, LoadImageFromUrl) — это `customComfy`, а НЕ `comfy`. В `comfy`
 * нельзя объявить nodepack-и, поэтому кастомные ноды не устанавливаются и граф
 * падает при загрузке. У `customComfy` обязателен `resources`: перечисляем чекпоинт
 * И все `comfy:nodepack` URN-ы; всё, что не указано, не установится (см. OpenAPI
 * CustomComfyInput). Поле графа — `workflow` (не `comfyWorkflow`). `trace:"logs"`
 * даёт стрим логов ComfyUI для диагностики.
 */
async function generateImageComfy(params: {
  apiToken: string;
  workflow: Record<string, unknown>;
  resources: string[];
  trace?: "none" | "logs" | "binary";
}): Promise<{ url: string }> {
  const extractUrl = (r: any): string | undefined => {
    const step = r?.steps?.[0];
    const imgs = (step?.output?.images || step?.output?.blobs) as Array<{ url?: string; available?: boolean }> | undefined;
    const img = imgs?.find((x) => x?.available !== false && x?.url) || imgs?.[0];
    return img?.url;
  };
  const body = {
    steps: [{
      $type: "customComfy",
      input: { workflow: params.workflow, resources: params.resources, trace: params.trace ?? "logs" },
    }],
  };
  // wait=0: submit возвращается сразу; первый прогон ставит nodepack-и (может быть
  // долгим), поэтому результат тянем поллингом. Окно щедрое — до ~7.5 мин.
  const response = await fetch("https://orchestration.civitai.com/v2/consumer/workflows?wait=0&allowMatureContent=true", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${params.apiToken}` },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const t = await response.text();
    logger.error({ status: response.status, body: t.slice(0, 700) }, "civitai_comfy_api_error");
    throw new Error(`Civitai customComfy HTTP ${response.status}`);
  }
  let result: any = await response.json();
  const first = extractUrl(result);
  if (first) return { url: first };
  const workflowId = result?.id;
  if (workflowId) {
    for (let i = 0; i < 90; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      const pollRes = await fetch(`https://orchestration.civitai.com/v2/consumer/workflows/${workflowId}`, {
        headers: { Authorization: `Bearer ${params.apiToken}` },
      });
      if (!pollRes.ok) continue;
      result = await pollRes.json();
      logger.info({ status: result?.status, attempt: i }, "civitai_comfy_poll");
      const u = extractUrl(result);
      if (u) return { url: u };
      if (result?.status === "failed" || result?.status === "cancelled" || result?.status === "canceled" || result?.status === "expired") {
        logger.error({ status: result?.status, body: JSON.stringify(result).slice(0, 700) }, "civitai_comfy_failed");
        throw new Error(`Civitai customComfy ${result?.status}`);
      }
    }
    throw new Error("Civitai customComfy timed out");
  }
  throw new Error("Civitai customComfy: no image URL in response");
}

/** Допустимые aspectRatio для Flux Kontext (enum из Civitai OpenAPI). */
const KONTEXT_ASPECTS = new Set(["21:9", "16:9", "4:3", "3:2", "1:1", "2:3", "3:4", "9:16", "9:21"]);

/**
 * Flux Kontext (нативный edit-движок Civitai): identity с референс-изображения без
 * ComfyUI. Шаг imageGen с engine "flux1-kontext"; референс(ы) — в `images`, текст —
 * инструкция/описание сцены. Модель dev|pro|max. Асинхронно: submit(wait=0) + поллинг.
 */
async function generateImageFluxKontext(params: {
  apiToken: string;
  model: string; // dev | pro | max
  prompt: string;
  images: string[];
  aspectRatio: string;
  guidanceScale: number;
  seed?: number;
}): Promise<{ url: string }> {
  const extractUrl = (r: any): string | undefined => {
    const step = r?.steps?.[0];
    const imgs = (step?.output?.images || step?.output?.blobs) as Array<{ url?: string; available?: boolean }> | undefined;
    const img = imgs?.find((x) => x?.available !== false && x?.url) || imgs?.[0];
    return img?.url;
  };
  const body = {
    steps: [{
      $type: "imageGen",
      input: {
        engine: "flux1-kontext",
        model: params.model,
        prompt: params.prompt,
        images: params.images,
        aspectRatio: params.aspectRatio,
        guidanceScale: params.guidanceScale,
        quantity: 1,
        ...(typeof params.seed === "number" ? { seed: params.seed } : {}),
      },
    }],
  };
  const response = await fetch("https://orchestration.civitai.com/v2/consumer/workflows?wait=0&allowMatureContent=true", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${params.apiToken}` },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const t = await response.text();
    logger.error({ status: response.status, body: t.slice(0, 700) }, "civitai_kontext_api_error");
    throw new Error(`Civitai Kontext HTTP ${response.status}`);
  }
  let result: any = await response.json();
  const first = extractUrl(result);
  if (first) return { url: first };
  const workflowId = result?.id;
  if (workflowId) {
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      const pollRes = await fetch(`https://orchestration.civitai.com/v2/consumer/workflows/${workflowId}`, {
        headers: { Authorization: `Bearer ${params.apiToken}` },
      });
      if (!pollRes.ok) continue;
      result = await pollRes.json();
      logger.info({ status: result?.status, attempt: i }, "civitai_kontext_poll");
      const u = extractUrl(result);
      if (u) return { url: u };
      if (result?.status === "failed" || result?.status === "cancelled" || result?.status === "canceled" || result?.status === "expired") {
        logger.error({ status: result?.status, body: JSON.stringify(result).slice(0, 700) }, "civitai_kontext_failed");
        throw new Error(`Civitai Kontext ${result?.status}`);
      }
    }
    throw new Error("Civitai Kontext timed out");
  }
  throw new Error("Civitai Kontext: no image URL in response");
}

async function generateImageAtlasCloud(params: {
  apiKey: string;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  seed?: number;
}): Promise<{ url: string }> {
  const { apiKey, modelId, prompt, negativePrompt, aspectRatio, seed } = params;

  // AtlasCloud требует 589824..2073600 пикселей всего (мин ~768x768). Размеры SDXL-шкалы
  // для каждого соотношения уже удовлетворяют этим границам; по умолчанию — квадрат 1024.
  const { width: w, height: h } = sdDimsForAspect("sdxl", aspectRatio, { width: 1024, height: 1024 });
  const size = `${w}*${h}`;

  const requestBody: Record<string, unknown> = {
    model: modelId,
    prompt,
    size,
    enable_prompt_expansion: false,
  };
  if (negativePrompt) {
    requestBody.negative_prompt = negativePrompt;
  }
  if (typeof seed === "number") {
    requestBody.seed = seed;
  }

  logger.info({ requestBody }, "atlascloud_image_request_body");

  const response = await fetch("https://api.atlascloud.ai/api/v1/model/generateImage", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errBody = await response.text();
    logger.error({ status: response.status, body: errBody }, "atlascloud_image_api_error");
    throw new Error("Atlas Cloud Image API error");
  }

  const rawResult = await response.json() as {
    data?: {
      id: string;
      status: string;
      outputs?: string[];
      urls?: { get?: string; cancel?: string };
    };
    id?: string;
    status?: string;
    outputs?: string[];
    urls?: { get?: string; cancel?: string };
  };

  const result = rawResult.data || rawResult as { id: string; status: string; outputs?: string[]; urls?: { get?: string; cancel?: string } };

  logger.info({ rawResult, id: result.id, status: result.status, urls: result.urls, outputs: result.outputs }, "atlascloud_image_initial_response");

  // Check if image was returned synchronously
  const immediateUrl = result.outputs?.[0]
    || (rawResult as any).output?.[0]
    || (rawResult as any).images?.[0]
    || (rawResult as any).url
    || (rawResult.data as any)?.output?.[0]
    || (rawResult.data as any)?.images?.[0];
  if (immediateUrl) {
    return { url: immediateUrl };
  }

  const predictionId = result.id || (rawResult as any).prediction_id || (rawResult as any).task_id;
  if (!predictionId) {
    logger.error({ rawResult }, "atlascloud_image_no_prediction_id");
    throw new Error("Atlas Cloud did not return a prediction ID");
  }

  const pollUrl = result.urls?.get || `https://api.atlascloud.ai/api/v1/model/prediction/${predictionId}`;
  logger.info({ pollUrl, predictionId }, "atlascloud_image_poll_url");

  const maxAttempts = 60;
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));

    const pollResponse = await fetch(pollUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    if (!pollResponse.ok) {
      const pollErrBody = await pollResponse.text().catch(() => "");
      logger.warn({ status: pollResponse.status, body: pollErrBody, pollUrl, predictionId, attempt: i }, "atlascloud_image_poll_error");
      continue;
    }

    const rawPoll = await pollResponse.json() as {
      data?: { id: string; status: string; outputs?: string[]; output?: string[]; images?: string[] };
      id?: string;
      status?: string;
      outputs?: string[];
      output?: string[];
      images?: string[];
    };

    const pollResult = rawPoll.data || rawPoll as { id: string; status: string; outputs?: string[]; output?: string[]; images?: string[] };

    logger.info({ status: pollResult.status, outputs: pollResult.outputs, output: pollResult.output, attempt: i }, "atlascloud_image_poll_result");

    if (pollResult.status === "completed" || pollResult.status === "succeeded") {
      const imageUrl = pollResult.outputs?.[0] || pollResult.output?.[0] || pollResult.images?.[0];
      if (imageUrl) {
        return { url: imageUrl };
      }
    }

    if (pollResult.status === "failed" || pollResult.status === "error" || pollResult.status === "canceled") {
      logger.error({ pollResult }, "atlascloud_image_generation_failed");
      throw new Error("Atlas Cloud image generation failed");
    }
  }

  throw new Error("Atlas Cloud image generation timed out");
}

/**
 * POST /ai/civitai/estimate — оценка стоимости генерации на чекпоинтах Civitai.
 *
 * Body: `{ airs: string[] }`. Для каждого AIR собирается тот же воркфлоу, что
 * и при обычной генерации (buildCivitaiImageRequest), и отправляется с
 * `whatif=true`: Civitai возвращает оценку `cost.total` в Buzz, генерация не
 * запускается и Buzz не списываются. Апскейл/hires-проход в оценку не входят.
 *
 * Ответ: `{ results: [{ air, buzz } | { air, error }] }`. Используется разделом
 * «Расходы» админки для автоматической цены моделей Civitai.
 */
app.post<{ Body: { airs?: unknown } }>("/ai/civitai/estimate", async (req, reply) => {
  let settings: Record<string, string>;
  try {
    settings = await fetchSettings();
  } catch (err) {
    logger.error({ err }, "failed_to_fetch_settings_civitai_estimate");
    return reply.status(503).send({ error: "Failed to fetch AI settings", details: settingsErrorDetails(err) });
  }
  const apiToken = settings.CIVITAI_API_TOKEN;
  if (!apiToken) return reply.status(503).send({ error: "Civitai API token not configured" });

  const airs = (Array.isArray(req.body?.airs) ? req.body.airs : [])
    .filter((a): a is string => typeof a === "string" && a.startsWith("urn:air:"))
    .slice(0, 100);
  const models = resolveCivitaiModels(settings);
  const results: Array<{ air: string; buzz?: number; error?: string }> = [];

  for (const air of airs) {
    try {
      const { requestBody } = buildCivitaiImageRequest({
        generationStyle: "",
        prompt: "portrait photo of a young woman, high quality",
        aspectRatio: "2:3",
        modelAir: air,
        models,
      });
      const res = await fetch("https://orchestration.civitai.com/v2/consumer/workflows?whatif=true&allowMatureContent=true", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiToken}` },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const wf = (await res.json()) as { cost?: { total?: unknown } };
      const total = Number(wf.cost?.total);
      if (!Number.isFinite(total) || total < 0) throw new Error("Civitai не вернул стоимость (cost.total)");
      results.push({ air, buzz: total });
    } catch (err: any) {
      logger.warn({ air, err: err?.message }, "civitai_estimate_failed");
      results.push({ air, error: String(err?.message ?? err) });
    }
  }
  return reply.send({ results });
});

/**
 * Генерация изображения в режиме img2img через ModelsLab.
 *
 * Используется, когда передан initImageUrl (фото персонажа). Модель опирается
 * на исходное изображение, поэтому результат сохраняет внешность персонажа,
 * а текстовый промпт меняет позу/действие/окружение.
 *
 * strength ~0.6 — баланс: достаточно похоже на оригинал, но поза заметно
 * меняется (0.45 давало почти точную копию аватара).
 * Возвращает прямой URL результата (с поллингом при processing).
 */
async function generateImg2ImgModelsLab(params: {
  apiKey: string;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  initImageUrl: string;
  width: number;
  height: number;
  seed?: number;
}): Promise<{ url: string }> {
  const { apiKey, modelId, prompt, negativePrompt, initImageUrl, width, height, seed } = params;

  const mlResponse = await fetch("https://modelslab.com/api/v6/images/img2img", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      key: apiKey,
      model_id: modelId,
      init_image: initImageUrl,
      prompt,
      negative_prompt: negativePrompt || "",
      width,
      height,
      samples: 1,
      strength: 0.6,
      safety_checker: "no",
      enhance_prompt: "no",
      num_inference_steps: 30,
      seed: seed ?? null,
    }),
  });

  if (!mlResponse.ok) {
    const errBody = await mlResponse.text().catch(() => "");
    logger.error({ status: mlResponse.status, body: errBody.slice(0, 500) }, "modelslab_img2img_api_error");
    throw new Error(`ModelsLab img2img API error: ${mlResponse.status}`);
  }

  let mlResult = await mlResponse.json() as {
    status: string;
    output?: string[];
    fetch_result?: string;
  };

  if (mlResult.status === "processing" && mlResult.fetch_result) {
    const fetchUrl = mlResult.fetch_result;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const pollRes = await fetch(fetchUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: apiKey }),
      });
      if (!pollRes.ok) continue;
      const poll = await pollRes.json() as { status: string; output?: string[] };
      if (poll.status === "success" && poll.output?.length) { mlResult = poll; break; }
      if (poll.status === "failed") throw new Error("ModelsLab img2img generation failed");
    }
  }

  if (mlResult.status !== "success" || !mlResult.output?.length) {
    throw new Error("ModelsLab img2img timed out or returned no image");
  }

  return { url: mlResult.output[0] };
}

app.post<{ Body: ImageGenerateBody }>("/ai/image/generate", async (req, reply) => {
  // prompt/negativePrompt — let: ниже дописываем NSFW-теги и мерджим глобальный
  // negative_prompt из настроек (единое поведение для всех путей генерации).
  let { prompt, negativePrompt } = req.body;
  const { model, provider, width, height, seed } = req.body;
  // Фото персонажа (img2img/Kontext) и референс Grok — во внешний провайдер
  // нельзя отдавать внутренние адреса MinIO: инлайним их в data URL.
  const initImageUrl = await inlineInternalImage(req.body.initImageUrl);
  const referenceImageUrl = await inlineInternalImage(req.body.referenceImageUrl);
  const contentMode: "nsfw" | "sfw" = req.body.contentMode === "sfw" ? "sfw" : "nsfw";

  if (!prompt) {
    return reply.status(400).send({ error: "prompt is required" });
  }

  let settings: Record<string, string>;
  try {
    settings = await fetchSettings();
  } catch (err) {
    logger.error({ err }, "failed_to_fetch_settings_image");
    return reply.status(503).send({ error: "Failed to fetch AI settings", details: settingsErrorDetails(err) });
  }

  // Последняя сетка от русских слов: если после клиентской сборки в промпте
  // осталась кириллица (например, RU option.prompt из манифеста), переводим на
  // английский, иначе провайдер получит смешанный RU/EN промпт и сломает генерацию.
  prompt = await ensureEnglishPrompt(prompt);

  // Grok (xAI) пропускает только SFW: внешняя модерация отклоняет NSFW-теги.
  // Для Grok-чекпоинтов всегда используем SFW-набор глобальных тегов.
  const grokSfwPrompt = applyPeopleCountHints(applyGlobalPromptSettings(settings, prompt, negativePrompt, "sfw").prompt, "").prompt;

  // Глобальные теги (позитив) + обязательный negative_prompt (мердж с пользовательским).
  // В SFW-режиме подставляются SFW-теги и SFW-негатив вместо NSFW.
  ({ prompt, negativePrompt } = applyGlobalPromptSettings(settings, prompt, negativePrompt, contentMode));
  // Число людей в кадре: поза на двоих — явно называем партнёра (иначе модель
  // рисует клон персонажа) и не запрещаем «лишних людей»; одиночная — «solo»
  // в позитив (работает и там, где негатив игнорируется: Z-Image Turbo, Flux, Grok).
  ({ prompt, negativePrompt } = applyPeopleCountHints(prompt, negativePrompt ?? ""));
  // Один цельный кадр: при конфликтующих сценах (поза в кровати + локация «сад»)
  // и вертикальном формате модели склеивают коллаж из 2–3 панелей.
  prompt = mergePromptParts(prompt, "single image, one continuous scene");
  negativePrompt = mergePromptParts(negativePrompt, "(collage, split screen, multiple panels, diptych, triptych, grid layout, comic panels, multiple views, picture in picture, frame border:1.3)");

  const modelId = model || settings.MODELSLAB_DEFAULT_MODEL || "realistic-vision-v51";
  // Точный чекпоинт Civitai для переиспользования: если сверху пришёл AIR
  // (сохранённый avatarModel персонажа) — генерируем именно на нём, а не на
  // случайном из пула, чтобы стиль/внешность совпадали с аватаром.
  const civitaiModelAir = model?.startsWith("urn:air:") ? model : undefined;

  // Метаданные фактической генерации — возвращаем воркеру, чтобы админ-раздел
  // «Генерации» показывал реальный отправленный промпт и настоящую модель
  // (для Civitai это конкретный чекпоинт model.air, а не generic "civitai").
  const sendResult = (
    url: string,
    meta: { model?: string; generationStyle?: string; width?: number; height?: number; finalPrompt?: string },
  ) =>
    reply.send({
      url,
      meta: {
        finalPrompt: meta.finalPrompt ?? prompt,
        finalNegativePrompt: negativePrompt,
        provider: provider || "modelslab",
        img2img: !!initImageUrl,
        model: meta.model,
        generationStyle: meta.generationStyle,
        width: meta.width,
        height: meta.height,
        seed,
      },
    });

  // ─── img2img: генерация по фото персонажа ──────────────────────────────
  // Если передан initImageUrl — генерируем «новую позу того же персонажа».
  // Приоритет — Civitai img2img на ТОМ ЖЕ стиле персонажа (сохраняет и
  // внешность, и стиль). Если персонаж не civitai или Civitai упал — мягкий
  // фолбэк на ModelsLab img2img, а затем на обычный text2img-поток ниже.
  if (initImageUrl) {
    // 1) Civitai img2img на стиле персонажа.
    if (provider === "civitai") {
      const civitaiToken = settings.CIVITAI_API_TOKEN;
      if (civitaiToken) {
        try {
          const generationStyle = req.body.generationStyle || "realism";
          // Сила изменения img2img: приоритет — значение из запроса (ползунок),
          // иначе глобальная настройка, иначе дефолт 0.65.
          const reqDenoise = (req.body as { denoise?: number }).denoise;
          const denoise = (typeof reqDenoise === "number" && reqDenoise > 0 && reqDenoise <= 1)
            ? reqDenoise
            : (Number(settings.CIVITAI_IMG2IMG_DENOISE) || 0.65);
          const result = await generateImageCivitai({
            apiToken: civitaiToken,
            generationStyle,
            prompt,
            negativePrompt,
            aspectRatio: req.body.aspectRatio,
            initImageUrl,
            denoise,
            seed,
            sfwPrompt: grokSfwPrompt,
            modelAir: civitaiModelAir,
            models: resolveCivitaiModels(settings),
          });

          const stored = await storeCivitaiImage(civitaiToken, result.url, settings, {
            upscale: true,
            log: { generationStyle, denoise, mode: "img2img" },
          });
          return sendResult(stored?.url ?? result.url, {
            model: result.model, generationStyle, finalPrompt: result.prompt,
            width: stored?.width ?? result.width, height: stored?.height ?? result.height,
          });
        } catch (err: any) {
          logger.warn({ err: err?.message }, "civitai_img2img_failed_fallback_to_modelslab");
          // продолжаем в ModelsLab img2img ниже
        }
      }
    }

    // 2) Fallback: ModelsLab img2img (не-civitai стили или ошибка Civitai выше).
    const mlKey = settings.MODELSLAB_API_KEY;
    if (mlKey) {
      try {
        const MODELSLAB_IMG_MODELS = ["realistic-vision-v51", "sdxl", "juggernaut-xl", "flux"];
        const i2iModel = MODELSLAB_IMG_MODELS.includes(modelId) ? modelId : "realistic-vision-v51";
        const i2iDefaults: Record<string, { w: number; h: number }> = {
          "realistic-vision-v51": { w: 512, h: 768 },
          "sdxl": { w: 1024, h: 1024 },
          "juggernaut-xl": { w: 1024, h: 1024 },
          "flux": { w: 1024, h: 1024 },
        };
        const dft = i2iDefaults[i2iModel] || { w: 512, h: 768 };
        const result = await generateImg2ImgModelsLab({
          apiKey: mlKey,
          modelId: i2iModel,
          prompt,
          negativePrompt,
          initImageUrl,
          width: width || dft.w,
          height: height || dft.h,
          seed,
        });

        const imageResponse = await fetch(result.url);
        if (imageResponse.ok) {
          const imageBuffer = Buffer.from(await imageResponse.arrayBuffer());
          const s3 = createS3Client();
          const bucket = env.S3_BUCKET || "media";
          if (s3) {
            try {
              const key = `images/${randomUUID()}.png`;
              const url = await uploadToS3(s3, bucket, key, imageBuffer, "image/png");
              logger.info({ key, i2iModel }, "img2img_uploaded_to_s3");
              return sendResult(url, { model: i2iModel, width: width || dft.w, height: height || dft.h });
            } catch (s3Err: any) {
              logger.warn({ err: s3Err }, "img2img_s3_upload_failed");
            }
          }
        }
        return sendResult(result.url, { model: i2iModel, width: width || dft.w, height: height || dft.h });
      } catch (err: any) {
        logger.warn({ err: err?.message }, "img2img_failed_fallback_to_text2img");
        // продолжаем в обычный поток ниже
      }
    }
  }

  // AtlasCloud routing
  if (provider === "atlascloud") {
    const atlasKey = settings.ATLASCLOUD_API_KEY;
    if (!atlasKey) {
      return reply.status(503).send({ error: "AtlasCloud API key not configured" });
    }
    try {
      const result = await generateImageAtlasCloud({
        apiKey: atlasKey,
        modelId,
        prompt,
        negativePrompt,
        aspectRatio: req.body.aspectRatio,
        seed,
      });

      const imageResponse = await fetch(result.url);
      if (!imageResponse.ok) {
        return sendResult(result.url, { model: modelId });
      }
      const imageBuffer = Buffer.from(await imageResponse.arrayBuffer());
      const s3 = createS3Client();
      const bucket = env.S3_BUCKET || "media";
      if (s3) {
        try {
          const key = `images/${randomUUID()}.png`;
          const url = await uploadToS3(s3, bucket, key, imageBuffer, "image/png");
          logger.info({ key, modelId }, "atlascloud_image_uploaded_to_s3");
          return sendResult(url, { model: modelId });
        } catch (s3Err: any) {
          logger.warn({ err: s3Err }, "atlascloud_image_s3_upload_failed");
        }
      }
      return sendResult(result.url, { model: modelId });
    } catch (err: any) {
      logger.error({ err }, "atlascloud_image_generation_error");
      if (isInsufficientBalance(0, String(err?.message ?? ""))) {
        return reply.status(402).send({ error: "INSUFFICIENT_BALANCE", provider: "atlascloud" });
      }
      return reply.status(502).send({ error: "AtlasCloud image generation failed", details: err.message });
    }
  }

  // Civitai RED routing
  if (provider === "civitai") {
    const civitaiToken = settings.CIVITAI_API_TOKEN;
    if (!civitaiToken) {
      return reply.status(503).send({ error: "Civitai API token not configured" });
    }
    const generationStyle = req.body.generationStyle || "realism";

    // ── Flux Kontext: сохранение лица с референса (нативный edit-движок Civitai). ──
    // Включается KONTEXT_ENABLED. Референс — аватар персонажа: приходит как
    // initImageUrl (img2img «как в чате»); если его нет — пробуем ipAdapterImageUrl.
    // Это отдельный движок (Flux), а не SDXL-чекпоинт персонажа: identity держится
    // референсом независимо от denoise. Модель dev|pro|max (KONTEXT_MODEL).
    const kontextRef = initImageUrl || (req.body as { ipAdapterImageUrl?: string }).ipAdapterImageUrl;
    // Per-request движок перекрывает глобальную настройку: engine="kontext" форсит
    // Kontext даже при KONTEXT_ENABLED=false; engine="sdxl" запрещает даже при true.
    const reqEngine = req.body.engine;
    const kontextOn = reqEngine === "kontext" || (reqEngine !== "sdxl" && settings.KONTEXT_ENABLED === "true");
    if (kontextOn && kontextRef) {
      try {
        const kmodel = settings.KONTEXT_MODEL || "dev";
        const guidance = Number(settings.KONTEXT_GUIDANCE) || 3.5;
        const reqAspect = typeof req.body.aspectRatio === "string" ? req.body.aspectRatio : "";
        const aspectRatio = KONTEXT_ASPECTS.has(reqAspect) ? reqAspect : (settings.KONTEXT_ASPECT && KONTEXT_ASPECTS.has(settings.KONTEXT_ASPECT) ? settings.KONTEXT_ASPECT : "3:4");
        const kontext = await generateImageFluxKontext({
          apiToken: civitaiToken,
          model: kmodel,
          prompt,
          images: [kontextRef],
          aspectRatio,
          guidanceScale: guidance,
          seed: typeof seed === "number" ? seed : undefined,
        });
        const stored = await storeCivitaiImage(civitaiToken, kontext.url, settings, {
          upscale: true,
          log: { generationStyle, mode: "flux-kontext", model: kmodel },
        });
        return sendResult(stored?.url ?? kontext.url, {
          model: `flux1-kontext-${kmodel}`, generationStyle, width: stored?.width, height: stored?.height,
        });
      } catch (err: any) {
        logger.error({ err }, "civitai_kontext_generation_error");
        if (isInsufficientBalance(0, String(err?.message ?? ""))) {
          return reply.status(402).send({ error: "INSUFFICIENT_BALANCE", provider: "civitai" });
        }
        return reply.status(502).send({ error: "Civitai Kontext generation failed", details: err.message });
      }
    }

    // ── Продвинутый режим: IP-Adapter identity через comfy-workflow (Фаза 1). ──
    // Включается настройкой COMFY_ENABLED и наличием ipAdapterImageUrl в запросе.
    // Граф рассчитан на SD-чекпоинты: для Flux/ZImage/Grok comfy-путь пропускаем
    // и идём в обычную генерацию (на том же выбранном чекпоинте).
    const ipAdapterImageUrl = (req.body as { ipAdapterImageUrl?: string }).ipAdapterImageUrl;
    const comfyModels = resolveCivitaiModels(settings);
    const comfyCfg = ipAdapterImageUrl && settings.COMFY_ENABLED === "true"
      ? (civitaiModelAir
          ? civitaiConfigForAir(civitaiModelAir, comfyModels)
          : (() => {
              const pool = activeCivitaiPool(comfyModels[generationStyle]);
              return pool[Math.floor(Math.random() * pool.length)];
            })())
      : undefined;
    if (ipAdapterImageUrl && comfyCfg && isSdBase(comfyCfg.base)) {
      try {
        const cfg = comfyCfg;
        const { width: cw, height: ch } = sdDimsForAspect(cfg.base, req.body.aspectRatio, { width: cfg.width, height: cfg.height });
        const preset = settings.IPADAPTER_PRESET || "PLUS (high strength)";
        // Явные модели IP-Adapter/CLIP-Vision (split-loader). Если обе заданы —
        // грузим их из resources как AIR (UnifiedLoader в песочнице Civitai не
        // находит clip_vision). Дефолт модели IP-Adapter — SDXL PLUS ViT-H на Civitai.
        const ipModelAir = settings.IPADAPTER_MODEL_AIR || "urn:air:sdxl:controlnet:civitai:277315@338834";
        const clipVisionAir = settings.CLIPVISION_MODEL_AIR || "";
        const useSplit = !!clipVisionAir;
        const workflow = buildComfyWorkflow({
          checkpointAir: cfg.air,
          prompt,
          negativePrompt: negativePrompt || "worst quality, low quality",
          width: cw, height: ch, steps: cfg.steps, cfgScale: cfg.cfgScale,
          seed: typeof seed === "number" ? seed : Math.floor(Math.random() * 2_147_483_647),
          ...a1111ToComfy(cfg.sampler, cfg.scheduler),
          ipAdapter: {
            imageUrl: ipAdapterImageUrl, preset, weight: Number(settings.IPADAPTER_WEIGHT) || 0.7,
            ...(useSplit ? { modelAir: ipModelAir, clipVisionAir } : {}),
          },
        });
        // resources ОБЯЗАТЕЛЕН для customComfy: чекпоинт + install-layer AIR-ы
        // кастомных нод. Civitai требует НЕ bare-nodepack URN, а layer-AIR
        // (urn:air:comfy:nodepacklayer:…) из шага comfyNodepackSnapshot.
        // Порядок резолва:
        //  1) IPADAPTER_NODEPACK_LAYERS (CSV layer-AIR) — ручной оверрайд (без снапшота);
        //  2) иначе снапшотим IPADAPTER_NODEPACKS (CSV bare-AIR, дефолт — подтверждённые
        //     в Comfy Registry: IPAdapter plus (Matteo) + art-venture (LoadImageFromUrl)),
        //     результат кэшируется на процесс.
        const defaultNodepacks = [
          "urn:air:comfy:nodepack:comfyregistry:matteo/comfyui_ipadapter_plus@2.0.0",
          "urn:air:comfy:nodepack:comfyregistry:protogaia/comfyui-art-venture@1.1.7",
        ];
        const manualLayers = (settings.IPADAPTER_NODEPACK_LAYERS || "")
          .split(",").map((s) => s.trim()).filter(Boolean);
        const bareNodepacks = (settings.IPADAPTER_NODEPACKS || "")
          .split(",").map((s) => s.trim()).filter(Boolean);
        const layers = manualLayers.length
          ? manualLayers
          : await snapshotNodepackLayers({ apiToken: civitaiToken, nodepacks: bareNodepacks.length ? bareNodepacks : defaultNodepacks });
        // В split-режиме модели IP-Adapter + CLIP-Vision объявляем как resources.
        const resources = [cfg.air, ...layers, ...(useSplit ? [ipModelAir, clipVisionAir] : [])];
        const comfy = await generateImageComfy({ apiToken: civitaiToken, workflow, resources, trace: "logs" });
        const stored = await storeCivitaiImage(civitaiToken, comfy.url, settings, {
          upscale: true,
          log: { generationStyle, mode: "comfy-ipadapter" },
        });
        return sendResult(stored?.url ?? comfy.url, {
          model: cfg.air, generationStyle, width: stored?.width, height: stored?.height,
        });
      } catch (err: any) {
        logger.error({ err }, "civitai_comfy_generation_error");
        if (isInsufficientBalance(0, String(err?.message ?? ""))) {
          return reply.status(402).send({ error: "INSUFFICIENT_BALANCE", provider: "civitai" });
        }
        return reply.status(502).send({ error: "Civitai comfy generation failed", details: err.message });
      }
    }

    try {
      // Повторы при сбоях Civitai; откат на другую модель пула — только когда
      // чекпоинт не закреплён (новый аватар: create, автогенерация).
      let result = await generateImageCivitaiResilient({
        apiToken: civitaiToken,
        generationStyle,
        prompt,
        negativePrompt,
        aspectRatio: req.body.aspectRatio,
        seed,
        // Аватар персонажа как референс — используется только Grok-чекпоинтами.
        referenceImageUrl,
        sfwPrompt: grokSfwPrompt,
        modelAir: civitaiModelAir ?? comfyCfg?.air,
        models: comfyModels,
      }, { allowFallback: !civitaiModelAir && !comfyCfg });

      // Hires-fix (аватар на /create): второй img2img-проход в большем разрешении.
      // Только SD1/SDXL — у Flux/ZImage/Grok нет такого img2img; им — обычный апскейл.
      // Не вышло — сохраняем базовую картинку с апскейлом, аватар всё равно будет.
      // Один бюджет на всю постобработку (hires + апскейл) — базовая картинка
      // уже есть, дальше не держим запрос дольше CIVITAI_POSTPROCESS_BUDGET_SEC.
      const postDeadline = civitaiPostprocessDeadline(settings);
      let hires = false;
      if (req.body.hiresFix && isSdBase(result.base)) {
        try {
          result = await hiresFixCivitai({
            apiToken: civitaiToken,
            base: result,
            prompt,
            negativePrompt,
            generationStyle,
            seed,
            models: comfyModels,
            settings,
            deadline: postDeadline,
          });
          hires = true;
        } catch (err: any) {
          logger.warn({ err: err?.message }, "civitai_hires_fix_failed_use_base");
        }
      }

      const stored = await storeCivitaiImage(civitaiToken, result.url, settings, {
        upscale: !hires,
        log: { generationStyle, hires },
        deadline: postDeadline,
      });
      return sendResult(stored?.url ?? result.url, {
        model: result.model, generationStyle, finalPrompt: result.prompt,
        width: stored?.width ?? result.width, height: stored?.height ?? result.height,
      });
    } catch (err: any) {
      logger.error({ err }, "civitai_image_generation_error");
      if (isInsufficientBalance(0, String(err?.message ?? ""))) {
        return reply.status(402).send({ error: "INSUFFICIENT_BALANCE", provider: "civitai" });
      }
      return reply.status(502).send({ error: "Civitai image generation failed", details: err.message });
    }
  }

  // ModelsLab flow
  const apiKey = settings.MODELSLAB_API_KEY;
  if (!apiKey) {
    return reply.status(503).send({ error: "ModelsLab API key not configured" });
  }

  const modelResDefaults: Record<string, { w: number; h: number }> = {
    "realistic-vision-v51": { w: 512, h: 768 },
    "sdxl": { w: 1024, h: 1024 },
    "juggernaut-xl": { w: 1024, h: 1024 },
    "flux": { w: 1024, h: 1024 },
  };
  const defaults = modelResDefaults[modelId];
  const imgWidth = width || defaults?.w || 512;
  const imgHeight = height || defaults?.h || 768;

  try {
    // 1. Запрос к ModelsLab text2img API
    const mlResponse = await fetch("https://modelslab.com/api/v6/images/text2img", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: apiKey,
        model_id: modelId,
        prompt,
        negative_prompt: negativePrompt || "",
        width: imgWidth,
        height: imgHeight,
        samples: 1,
        safety_checker: "no",
        enhance_prompt: "no",
        self_attention: "yes",
        num_inference_steps: 30,
        seed: seed ?? null,
      }),
    });

    if (!mlResponse.ok) {
      const errBody = await mlResponse.text();
      logger.error({ status: mlResponse.status, body: errBody }, "modelslab_api_error");
      if (isInsufficientBalance(mlResponse.status, errBody)) {
        return reply.status(402).send({ error: "INSUFFICIENT_BALANCE", provider: "modelslab" });
      }
      return reply.status(502).send({ error: "ModelsLab API error" });
    }

    let mlResult = await mlResponse.json() as {
      status: string;
      output?: string[];
      fetch_result?: string;
      eta?: number;
      message?: string;
    };

    // ModelsLab отдаёт нехватку баланса как 200 + { status: "error", message }.
    if (mlResult.status === "error") {
      const msg = String(mlResult.message ?? "");
      logger.error({ message: msg }, "modelslab_image_error");
      if (isInsufficientBalance(0, msg)) {
        return reply.status(402).send({ error: "INSUFFICIENT_BALANCE", provider: "modelslab" });
      }
      return reply.status(502).send({ error: "Image generation failed" });
    }

    // 2. Если статус "processing" — поллить fetch_result
    if (mlResult.status === "processing" && mlResult.fetch_result) {
      const fetchUrl = mlResult.fetch_result;
      const maxAttempts = 20; // 20 * 3s = 60 секунд максимум
      for (let i = 0; i < maxAttempts; i++) {
        await new Promise((resolve) => setTimeout(resolve, 3000));

        const pollResponse = await fetch(fetchUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: apiKey }),
        });

        if (!pollResponse.ok) {
          logger.warn({ status: pollResponse.status, attempt: i }, "modelslab_poll_error");
          continue;
        }

        const pollResult = await pollResponse.json() as {
          status: string;
          output?: string[];
        };

        if (pollResult.status === "success" && pollResult.output?.length) {
          mlResult = pollResult;
          break;
        }

        if (pollResult.status === "failed") {
          return reply.status(502).send({ error: "Image generation failed" });
        }
      }
    }

    // 3. Проверяем наличие результата
    if (mlResult.status !== "success" || !mlResult.output?.length) {
      return reply.status(502).send({ error: "Image generation timed out or failed" });
    }

    const imageUrl = mlResult.output[0];
    logger.info({ imageUrl }, "image_url_received");

    // 4. Скачиваем изображение (с retry — CDN может быть не сразу готов)
    let imageResponse: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      try {
        imageResponse = await fetch(imageUrl);
        if (imageResponse.ok) break;
        logger.warn({ status: imageResponse.status, attempt, imageUrl }, "image_download_retry");
      } catch (dlErr: any) {
        logger.warn({ err: dlErr.message, attempt, imageUrl }, "image_download_fetch_error");
      }
    }

    if (!imageResponse || !imageResponse.ok) {
      logger.error({ imageUrl, status: imageResponse?.status }, "image_download_failed");
      return reply.status(502).send({ error: "Failed to download generated image" });
    }
    const imageBuffer = Buffer.from(await imageResponse.arrayBuffer());

    // 5. Загружаем в S3
    const s3 = createS3Client();
    const bucket = env.S3_BUCKET || "media";

    if (s3) {
      const key = `images/${randomUUID()}.png`;
      try {
        const url = await uploadToS3(s3, bucket, key, imageBuffer, "image/png");
        logger.info({ key, modelId }, "image_uploaded_to_s3");
        return sendResult(url, { model: modelId, width: imgWidth, height: imgHeight });
      } catch (s3Err: any) {
        logger.warn({ err: s3Err }, "image_s3_upload_failed");
      }
    }

    // Fallback: вернуть оригинальный URL если S3 не настроен
    return sendResult(imageUrl, { model: modelId, width: imgWidth, height: imgHeight });
  } catch (err: any) {
    logger.error({ err }, "image_generation_error");
    return reply.status(502).send({ error: "Image generation failed", details: err.message });
  }
});

// ─── Video Generation ────────────────────────────────────────────────────────

/**
 * Тело запроса для генерации видео.
 */
interface VideoGenerateBody {
  /** Текстовый промпт для генерации */
  prompt: string;
  /** Негативный промпт */
  negativePrompt?: string;
  /** ID модели для видео */
  model?: string;
  /** Ширина видео в пикселях (ModelsLab) */
  width?: number;
  /** Высота видео в пикселях (ModelsLab) */
  height?: number;
  /** Провайдер: "modelslab" | "atlascloud" */
  provider?: string;
  /** Соотношение сторон для Atlas Cloud: "16:9", "9:16", "1:1", etc. */
  aspectRatio?: string;
  /** Длительность видео в секундах */
  duration?: number;
  /** Режим генерации: "scratch" | "img2vid" | "continue" */
  mode?: string;
  /** S3-ключ исходного изображения (режим img2vid) */
  initImageKey?: string;
  /** S3-ключ исходного видео (режим continue) */
  initVideoKey?: string;
  /** Seed генерации; если задан — фиксирует результат для воспроизводимости. */
  seed?: number;
  /** Режим контента: "nsfw" | "sfw". Определяет набор промпт-тегов и негатива. */
  contentMode?: "nsfw" | "sfw";
}

/** Строит публичный URL объекта S3 из ключа (для передачи провайдеру, который скачивает медиа). */
function keyToPublicUrl(key: string): string {
  const bucket = env.S3_BUCKET || "media";
  const publicBase = (env.S3_PUBLIC_URL || env.S3_ENDPOINT || "").replace(/\/$/, "");
  return `${publicBase}/${bucket}/${key}`;
}

/**
 * Считывает объект S3 по ключу через внутренний media-стрим API и возвращает base64 data URI.
 * Используется, чтобы передавать входное медиа провайдеру инлайн — без зависимости от
 * публично доступного S3_PUBLIC_URL (важно в dev, где S3 — внутренний MinIO).
 */
async function keyToBase64DataUri(key: string): Promise<string> {
  const res = await fetch(`${API_BASE}/media/stream?key=${encodeURIComponent(key)}`);
  if (!res.ok) {
    throw new Error(`Failed to read media for key ${key}: ${res.status}`);
  }
  const contentType = res.headers.get("content-type") || "application/octet-stream";
  const buf = Buffer.from(await res.arrayBuffer());
  return `data:${contentType};base64,${buf.toString("base64")}`;
}

/** Маппинг соотношения сторон → формат размера Atlas Cloud (width*height). */
function atlasSizeForAspect(aspectRatio?: string): string {
  const sizeMap: Record<string, string> = {
    "16:9": "1920*1080",
    "9:16": "1080*1920",
    "1:1": "1440*1440",
    "4:5": "1024*1280",
    "5:4": "1280*1024",
    "4:3": "1632*1248",
    "3:4": "1248*1632",
  };
  return sizeMap[aspectRatio || "16:9"] || "1920*1080";
}

/**
 * Генерация видео через ModelsLab text2video API.
 * Возвращает URL готового видео.
 */
async function generateVideoModelsLab(params: {
  apiKey: string;
  modelId: string;
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  seed?: number;
}): Promise<{ url: string }> {
  const { apiKey, modelId, prompt, negativePrompt, width, height, seed } = params;
  return runModelsLabVideo(apiKey, "https://modelslab.com/api/v6/video/text2video", {
    key: apiKey,
    model_id: modelId,
    prompt,
    negative_prompt: negativePrompt,
    width,
    height,
    num_frames: 16,
    num_inference_steps: 20,
    guidance_scale: 7,
    output_type: "mp4",
    safety_checker: false,
    safety_checker_type: "none",
    seed: seed ?? null,
  });
}

/**
 * Image-to-video через ModelsLab img2video API (init_image задаёт первый кадр).
 */
async function generateVideoModelsLabFromImage(params: {
  apiKey: string;
  modelId: string;
  prompt: string;
  negativePrompt: string;
  imageUrl: string;
  width: number;
  height: number;
  seed?: number;
}): Promise<{ url: string }> {
  const { apiKey, modelId, prompt, negativePrompt, imageUrl, width, height, seed } = params;
  return runModelsLabVideo(apiKey, "https://modelslab.com/api/v6/video/img2video", {
    key: apiKey,
    model_id: modelId || "svd",
    init_image: imageUrl,
    prompt,
    negative_prompt: negativePrompt,
    width,
    height,
    num_frames: 25,
    num_inference_steps: 20,
    output_type: "mp4",
    safety_checker: false,
    safety_checker_type: "none",
    seed: seed ?? null,
  });
}

/**
 * Отправляет запрос в ModelsLab video API и поллит результат до готовности.
 * Используется для text2video и img2video.
 */
async function runModelsLabVideo(
  apiKey: string,
  endpoint: string,
  body: Record<string, unknown>,
): Promise<{ url: string }> {
  const mlResponse = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!mlResponse.ok) {
    const errBody = await mlResponse.text();
    logger.error({ status: mlResponse.status, body: errBody }, "modelslab_video_api_error");
    throw new Error("ModelsLab Video API error");
  }

  let mlResult = await mlResponse.json() as {
    status: string;
    output?: string[];
    fetch_result?: string;
    future_links?: string[];
    eta?: number;
    id?: number;
    messege?: string;
  };

  logger.info({ status: mlResult.status, eta: mlResult.eta, hasOutput: !!mlResult.output?.length, fetchResult: mlResult.fetch_result, futureLinks: mlResult.future_links, id: mlResult.id, messege: mlResult.messege }, "modelslab_video_initial_response");

  const fetchUrl = mlResult.fetch_result
    || (mlResult.id ? `https://modelslab.com/api/v6/video/fetch/${mlResult.id}` : null);

  if ((mlResult.status === "processing" || mlResult.status === "queued") && fetchUrl) {
    const maxAttempts = 60;
    for (let i = 0; i < maxAttempts; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5000));

      const pollResponse = await fetch(fetchUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: apiKey }),
      });

      if (!pollResponse.ok) {
        logger.warn({ status: pollResponse.status, attempt: i }, "modelslab_video_poll_error");
        continue;
      }

      const pollResult = await pollResponse.json() as {
        status: string;
        output?: string[];
        future_links?: string[];
      };

      logger.info({ status: pollResult.status, hasOutput: !!pollResult.output?.length, attempt: i }, "modelslab_video_poll_result");

      if (pollResult.status === "success" && pollResult.output?.length) {
        mlResult = pollResult;
        break;
      }

      if (pollResult.status === "success" && pollResult.future_links?.length) {
        mlResult = { ...pollResult, output: pollResult.future_links };
        break;
      }

      if (pollResult.status === "failed" || pollResult.status === "error") {
        logger.error({ pollResult }, "modelslab_video_generation_failed");
        throw new Error("Video generation failed");
      }
    }
  }

  const outputUrls = mlResult.output || (mlResult as any).future_links;
  if (mlResult.status !== "success" || !outputUrls?.length) {
    logger.error({ finalStatus: mlResult.status, mlResult }, "modelslab_video_no_output");
    throw new Error("Video generation timed out or failed");
  }

  return { url: outputUrls[0] };
}

/**
 * Отправляет запрос в Atlas Cloud generateVideo и поллит результат до готовности.
 * Используется для text-to-video, image-to-video и continue (video extension).
 */
/** Короткое сообщение об ошибке из тела ответа Atlas Cloud (JSON message/msg или текст). */
function atlasErrorMessage(body: string): string {
  try {
    const j = JSON.parse(body) as { message?: string; msg?: string; error?: string | { message?: string } };
    const m = j.message || j.msg || (typeof j.error === "string" ? j.error : j.error?.message);
    if (m) return String(m).slice(0, 300);
  } catch { /* не JSON */ }
  return body.slice(0, 300) || "empty response";
}

/**
 * NSFW image-to-video модель Atlas Cloud — пара к atlascloud/van-2.6/text-to-video.
 * Старый id `atlascloud/wan-2.6-spicy/image-to-video` в каталоге Atlas не существует
 * (запрос падал 4xx) — он мог остаться в уже созданных задачах, поэтому маппим.
 */
const ATLAS_I2V_DEFAULT_MODEL = "atlascloud/van-2.6/image-to-video";
const ATLAS_LEGACY_MODEL_IDS: Record<string, string> = {
  "atlascloud/wan-2.6-spicy/image-to-video": ATLAS_I2V_DEFAULT_MODEL,
};

async function submitAndPollAtlasCloudVideo(
  apiKey: string,
  requestBody: Record<string, unknown>,
): Promise<{ url: string }> {
  // Не логируем base64-медиа целиком — только его размер.
  const loggableBody = { ...requestBody };
  for (const k of ["image", "video"]) {
    const v = loggableBody[k];
    if (typeof v === "string" && v.length > 256) loggableBody[k] = `<${k}:${v.length} chars>`;
  }
  logger.info({ requestBody: loggableBody }, "atlascloud_video_request_body");

  const response = await fetch("https://api.atlascloud.ai/api/v1/model/generateVideo", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errBody = await response.text();
    logger.error({ status: response.status, body: errBody }, "atlascloud_video_api_error");
    // Причину от Atlas (неизвестная модель, неверное поле и т.п.) прокидываем в
    // ошибку задачи — иначе в UI/админке видно только «Atlas Cloud Video API error».
    throw new Error(`Atlas Cloud Video API error (HTTP ${response.status}): ${atlasErrorMessage(errBody)}`);
  }

  const rawResult = await response.json() as {
    data?: {
      id: string;
      status: string;
      outputs?: string[];
      urls?: { get?: string; cancel?: string };
    };
    id?: string;
    status?: string;
    urls?: { get?: string; cancel?: string };
  };

  // Atlas Cloud wraps response in "data" key
  const result = rawResult.data || rawResult as { id: string; status: string; outputs?: string[]; urls?: { get?: string; cancel?: string } };

  logger.info({ id: result.id, status: result.status, urls: result.urls, rawKeys: Object.keys(rawResult) }, "atlascloud_video_initial_response");

  const predictionId = result.id;
  if (!predictionId) {
    throw new Error("Atlas Cloud did not return a prediction ID");
  }

  // Use API-provided polling URL if available, fallback to constructed URL
  const pollUrl = result.urls?.get || `https://api.atlascloud.ai/api/v1/model/prediction/${predictionId}`;
  logger.info({ pollUrl, hasUrlsGet: !!result.urls?.get }, "atlascloud_poll_url");
  const maxAttempts = 120; // 120 * 5s = 600 секунд максимум
  const MAX_CONSECUTIVE_5XX = 5;
  let consecutive5xx = 0;
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5000));

    const pollResponse = await fetch(pollUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    if (!pollResponse.ok) {
      const errBody = await pollResponse.text().catch(() => "");
      logger.warn({ status: pollResponse.status, attempt: i, body: errBody.slice(0, 500) }, "atlascloud_video_poll_error");
      // 4xx — терминальная ошибка prediction (битый запрос/упавшая задача): выходим сразу.
      if (pollResponse.status >= 400 && pollResponse.status < 500) {
        throw new Error(`Atlas Cloud prediction failed (HTTP ${pollResponse.status})`);
      }
      // 5xx — возможно временная; выходим после нескольких подряд, чтобы не молотить 10 минут.
      if (++consecutive5xx >= MAX_CONSECUTIVE_5XX) {
        throw new Error(`Atlas Cloud prediction polling failed (${consecutive5xx}× HTTP ${pollResponse.status})`);
      }
      continue;
    }

    const rawPoll = await pollResponse.json() as {
      data?: {
        id: string;
        status: string;
        outputs?: string[];
      };
      id?: string;
      status?: string;
      outputs?: string[];
    };

    // Atlas Cloud wraps response in "data" key
    const pollResult = rawPoll.data || rawPoll as { id: string; status: string; outputs?: string[] };
    consecutive5xx = 0; // успешный ответ — сбрасываем счётчик ошибок

    logger.info({ status: pollResult.status, hasOutputs: !!pollResult.outputs?.length, attempt: i }, "atlascloud_video_poll_result");

    if (pollResult.status === "completed" || pollResult.status === "succeeded") {
      const videoUrl = pollResult.outputs?.[0];
      if (videoUrl) {
        return { url: videoUrl };
      }
    }

    if (pollResult.status === "failed" || pollResult.status === "error" || pollResult.status === "canceled") {
      logger.error({ pollResult }, "atlascloud_video_generation_failed");
      const reason = (pollResult as { error?: string }).error;
      throw new Error(`Atlas Cloud video generation failed${reason ? `: ${String(reason).slice(0, 300)}` : ""}`);
    }
  }

  throw new Error("Atlas Cloud video generation timed out");
}

/** Wan 2.7: у модели свои имена полей (resolution, ratio, prompt_extend) и короткий негатив. */
const isWan27 = (modelId: string) => modelId.startsWith("alibaba/wan-2.7/");
const WAN27_NEGATIVE_MAX = 500;
const WAN27_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4"];

/** «Качественное» видео 1080P: с нуля или из изображения (imageUrl). */
async function generateVideoWan27(params: {
  apiKey: string;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  imageUrl?: string;
  duration?: number;
  seed?: number;
}): Promise<{ url: string }> {
  const { apiKey, modelId, prompt, negativePrompt, aspectRatio, imageUrl, duration, seed } = params;
  const nearest: Record<string, string> = { "4:5": "3:4", "5:4": "4:3" };
  const ratio = nearest[aspectRatio ?? ""] ?? aspectRatio ?? "16:9";

  return submitAndPollAtlasCloudVideo(apiKey, {
    model: modelId,
    prompt,
    negative_prompt: negativePrompt?.slice(0, WAN27_NEGATIVE_MAX) || undefined,
    // Из изображения кадр наследует его пропорции, ratio есть только у text-to-video.
    ...(imageUrl ? { image: imageUrl } : { ratio: WAN27_RATIOS.includes(ratio) ? ratio : "16:9" }),
    resolution: "1080P",
    duration: duration || 5,
    prompt_extend: false,
    seed: seed ?? -1,
  });
}

/**
 * Генерация видео через Atlas Cloud API (text-to-video).
 * Поддерживает NSFW модели (spicy).
 */
async function generateVideoAtlasCloud(params: {
  apiKey: string;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  duration?: number;
  seed?: number;
}): Promise<{ url: string }> {
  const { apiKey, modelId, prompt, negativePrompt, aspectRatio, duration, seed } = params;

  return submitAndPollAtlasCloudVideo(apiKey, {
    model: modelId,
    prompt,
    negative_prompt: negativePrompt || undefined,
    size: atlasSizeForAspect(aspectRatio),
    duration: duration || 5,
    enable_prompt_expansion: false,  // MUST be false for NSFW — default true rewrites/censors the prompt
    shot_type: "single",
    generate_audio: false,
    seed: seed ?? -1,
  });
}

/**
 * Image-to-video через Atlas Cloud (модель atlascloud/van-2.6/image-to-video, NSFW).
 * Исходное изображение задаёт первый кадр и соотношение сторон.
 * Схема модели: resolution только "1080p", duration 5/10/15.
 */
async function generateVideoAtlasCloudFromImage(params: {
  apiKey: string;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  imageUrl: string;
  duration?: number;
  seed?: number;
}): Promise<{ url: string }> {
  const { apiKey, modelId, prompt, negativePrompt, imageUrl, duration, seed } = params;

  return submitAndPollAtlasCloudVideo(apiKey, {
    model: modelId,
    prompt,
    image: imageUrl,
    negative_prompt: negativePrompt || undefined,
    duration: duration || 5,
    resolution: "1080p",
    enable_prompt_expansion: false,
    shot_type: "single",
    generate_audio: false,
    seed: seed ?? -1,
  });
}

/**
 * Continue / extend existing video через Atlas Cloud (модель wan-2.7/image-to-video,
 * режим video continuation: на вход подаётся URL существующего видео).
 */
async function generateVideoAtlasCloudContinue(params: {
  apiKey: string;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  videoUrl: string;
  duration?: number;
  seed?: number;
}): Promise<{ url: string }> {
  const { apiKey, modelId, prompt, negativePrompt, videoUrl, duration, seed } = params;

  return submitAndPollAtlasCloudVideo(apiKey, {
    model: modelId,
    prompt,
    video: videoUrl,
    negative_prompt: negativePrompt || undefined,
    duration: duration || 5,
    // Схема alibaba/wan-2.7/image-to-video: resolution "720P" | "1080P" (заглавная P),
    // переписывание промпта — prompt_extend (а не enable_prompt_expansion).
    resolution: "720P",
    prompt_extend: false,
    seed: seed ?? -1,
  });
}

/**
 * Скачивает видео по URL и загружает в S3.
 * Возвращает S3 URL или оригинальный URL как fallback.
 */
async function downloadAndUploadVideo(videoUrl: string): Promise<string> {
  logger.info({ videoUrl }, "video_url_received");

  let videoResponse: Response | null = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const delay = attempt === 0 ? 10000 : 5000;
    await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      videoResponse = await fetch(videoUrl);
      if (videoResponse.ok) break;
      logger.warn({ status: videoResponse.status, attempt, videoUrl }, "video_download_retry");
    } catch (dlErr: any) {
      logger.warn({ err: dlErr.message, attempt, videoUrl }, "video_download_fetch_error");
    }
  }

  if (!videoResponse || !videoResponse.ok) {
    logger.error({ videoUrl, status: videoResponse?.status, statusText: videoResponse?.statusText }, "video_download_failed_returning_direct_url");
    return videoUrl;
  }
  const videoBuffer = Buffer.from(await videoResponse.arrayBuffer());
  logger.info({ videoBufferSize: videoBuffer.length, contentType: videoResponse.headers.get("content-type") }, "video_downloaded_successfully");

  // Загружаем в S3 только если задан S3_PUBLIC_URL — иначе URL будет внутренним docker-адресом
  // и браузер не сможет воспроизвести видео. S3_PUBLIC_URL = публичный адрес MinIO/S3 для браузера.
  const s3 = createS3Client();
  const bucket = env.S3_BUCKET || "media";
  logger.info({ s3Available: !!s3, bucket, s3Endpoint: env.S3_ENDPOINT, videoBufferSize: videoBuffer.length }, "video_s3_upload_attempt");

  if (s3) {
    const key = `videos/${randomUUID()}.mp4`;
    try {
      const url = await uploadToS3(s3, bucket, key, videoBuffer, "video/mp4");
      logger.info({ key }, "video_uploaded_to_s3");
      return url;
    } catch (s3Err: any) {
      logger.error({ err: s3Err.message, code: s3Err.Code || s3Err.code, endpoint: env.S3_ENDPOINT }, "video_s3_upload_failed");
    }
  } else {
    logger.error({ s3Endpoint: env.S3_ENDPOINT, hasAccessKey: !!env.S3_ACCESS_KEY, hasSecretKey: !!env.S3_SECRET_KEY }, "video_s3_client_not_created");
  }

  return videoUrl;
}

/**
 * POST /ai/video/generate
 *
 * Генерирует видео через ModelsLab или Atlas Cloud и загружает результат в S3.
 * Роутинг по провайдеру: "atlascloud" для NSFW моделей, "modelslab" по умолчанию.
 */
app.post<{ Body: VideoGenerateBody }>("/ai/video/generate", async (req, reply) => {
  let { prompt, negativePrompt } = req.body;
  const { model, width, height, provider, mode, initImageKey, initVideoKey, seed } = req.body;

  if (!prompt) {
    return reply.status(400).send({ error: "prompt is required" });
  }

  if (mode === "img2vid" && !initImageKey) {
    return reply.status(400).send({ error: "initImageKey is required for img2vid mode" });
  }
  if (mode === "continue" && !initVideoKey) {
    return reply.status(400).send({ error: "initVideoKey is required for continue mode" });
  }

  let settings: Record<string, string>;
  try {
    settings = await fetchSettings();
  } catch (err) {
    logger.error({ err }, "failed_to_fetch_settings_video");
    return reply.status(503).send({ error: "Failed to fetch AI settings", details: settingsErrorDetails(err) });
  }

  // Русская сетка + глобальные теги и обязательный negative_prompt (мердж).
  // В SFW-режиме подставляются SFW-теги и SFW-негатив вместо NSFW.
  prompt = await ensureEnglishPrompt(prompt);
  const videoContentMode: "nsfw" | "sfw" = req.body.contentMode === "sfw" ? "sfw" : "nsfw";
  ({ prompt, negativePrompt } = applyGlobalPromptSettings(settings, prompt, negativePrompt, videoContentMode));

  const vidWidth = width || 512;
  const vidHeight = height || 512;

  try {
    let videoResult: { url: string };

    if (provider === "atlascloud") {
      const apiKey = settings.ATLASCLOUD_API_KEY;
      if (!apiKey) {
        return reply.status(503).send({ error: "Atlas Cloud API key not configured" });
      }
      logger.info({ model, provider: "atlascloud", mode }, "video_generation_start");

      if (mode === "img2vid") {
        // Передаём изображение инлайн (base64) — AtlasCloud не сможет скачать его с внутреннего S3.
        const modelId = (model && ATLAS_LEGACY_MODEL_IDS[model]) || model || ATLAS_I2V_DEFAULT_MODEL;
        const generate = isWan27(modelId) ? generateVideoWan27 : generateVideoAtlasCloudFromImage;
        videoResult = await generate({
          apiKey,
          modelId,
          prompt,
          negativePrompt,
          imageUrl: await keyToBase64DataUri(initImageKey!),
          duration: req.body.duration,
          seed,
        });
      } else if (mode === "continue") {
        videoResult = await generateVideoAtlasCloudContinue({
          apiKey,
          modelId: model || "alibaba/wan-2.7/image-to-video",
          prompt,
          negativePrompt,
          videoUrl: await keyToBase64DataUri(initVideoKey!),
          duration: req.body.duration,
          seed,
        });
      } else {
        const modelId = model || "atlascloud/van-2.6/text-to-video";
        const generate = isWan27(modelId) ? generateVideoWan27 : generateVideoAtlasCloud;
        videoResult = await generate({
          apiKey,
          modelId,
          prompt,
          negativePrompt,
          aspectRatio: req.body.aspectRatio,
          duration: req.body.duration,
          seed,
        });
      }
    } else {
      const apiKey = settings.MODELSLAB_API_KEY;
      if (!apiKey) {
        return reply.status(503).send({ error: "ModelsLab API key not configured" });
      }
      const modelId = model || settings.MODELSLAB_DEFAULT_VIDEO_MODEL || "wan2.1";
      logger.info({ modelId, provider: "modelslab", mode }, "video_generation_start");

      if (mode === "img2vid") {
        videoResult = await generateVideoModelsLabFromImage({
          apiKey,
          modelId: settings.MODELSLAB_IMG2VIDEO_MODEL || "svd",
          prompt,
          negativePrompt: negativePrompt || "",
          imageUrl: keyToPublicUrl(initImageKey!),
          width: vidWidth,
          height: vidHeight,
          seed,
        });
      } else {
        // ModelsLab не поддерживает continue — для continue используйте Atlas Cloud.
        videoResult = await generateVideoModelsLab({
          apiKey,
          modelId,
          prompt,
          negativePrompt: negativePrompt || "",
          width: vidWidth,
          height: vidHeight,
          seed,
        });
      }
    }

    const finalUrl = await downloadAndUploadVideo(videoResult.url);
    return reply.send({ url: finalUrl });
  } catch (err: any) {
    logger.error({ err, provider }, "video_generation_error");
    return reply.status(502).send({ error: "Video generation failed", details: err.message });
  }
});

// ─── Translate ──────────────────────────────────────────────────────────────

/** Маппинг названий языков → ISO 639-1 коды для google-translate-api */
const LANG_MAP: Record<string, string> = {
  english: "en",
  russian: "ru",
  spanish: "es",
  french: "fr",
  german: "de",
  chinese: "zh-CN",
  japanese: "ja",
  korean: "ko",
};

/**
 * POST /ai/translate
 * Переводит текст на указанный язык через Google Translate (дословный перевод без цензуры).
 * Fallback на OpenAI если Google Translate недоступен.
 * Используется для перевода пользовательских промптов перед генерацией изображений/видео.
 */
app.post<{ Body: { text: string; targetLang: string } }>("/ai/translate", async (req, reply) => {
  const requestId = getRequestId(req.raw, env.REQUEST_ID_HEADER);
  const { text, targetLang } = req.body;

  if (!text || !targetLang) {
    return reply.status(400).send({ error: "text and targetLang are required" });
  }

  logger.info({ requestId, targetLang, textLength: text.length }, "translate_start");

  const targetCode = LANG_MAP[targetLang.toLowerCase()] || targetLang;

  // Основной перевод — Google Translate (дословный, без фильтрации контента)
  try {
    const result = await googleTranslate(text, { to: targetCode });
    logger.info({ requestId }, "translate_done_google");
    return reply.send({ translated: result.text });
  } catch (googleErr: any) {
    logger.warn({ err: googleErr, requestId }, "translate_google_failed_trying_openai");
  }

  // Fallback — OpenAI (если Google Translate упал)
  let settings: Record<string, string>;
  try {
    settings = await fetchSettings();
  } catch (err) {
    logger.error({ err, requestId }, "translate_fallback_settings_error");
    return reply.status(502).send({ error: "Translation failed and settings unavailable" });
  }

  const apiKey = settings.OPENAI_API_KEY;
  if (!apiKey) {
    logger.error({ requestId }, "translate_no_fallback_api_key");
    return reply.status(502).send({ error: "Translation failed and no OpenAI fallback available" });
  }

  try {
    const openai = createOpenAIClient(apiKey);
    const model = settings.OPENAI_MODEL || "gpt-4o";
    const response = await openai.chat.completions.create({
      model,
      messages: [
        {
          role: "system",
          content: `Translate the following text to ${targetLang}. Return ONLY the translated text.`,
        },
        { role: "user", content: text },
      ],
      temperature: 0.3,
    });
    const translated = response.choices[0]?.message?.content?.trim() || text;
    logger.info({ requestId }, "translate_done_openai_fallback");
    return reply.send({ translated });
  } catch (openaiErr: any) {
    logger.error({ err: openaiErr, requestId }, "translate_fallback_error");
    return reply.status(502).send({ error: "Translation failed", details: openaiErr.message });
  }
});

// ─── Start Server ────────────────────────────────────────────────────────────

// 0.0.0.0 — слушаем на всех интерфейсах (обязательно для Docker)
app.listen({ port: env.AI_PORT, host: "0.0.0.0" })
  .then(() => logger.info({ port: env.AI_PORT }, "ai_started"))
  .catch((err) => {
    logger.error({ err }, "ai_failed_to_start");
    process.exit(1); // Код 1 → Docker/k8s перезапустит контейнер
  });
