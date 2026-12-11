/**
 * @file moderation.service.ts
 * @description Обязательная проверка запроса генерации на запрещённое — до
 * постановки задания и до списания кредитов. Два рубежа:
 *  1) словарь (moderation-rules.ts) + расширение из админки (AppSetting
 *     MODERATION_BLOCKLIST / MODERATION_REAL_PERSONS — JSON-массив или строки);
 *  2) LLM-классификация через AI-сервис (/ai/moderate), результат кэшируется.
 *
 * Если LLM недоступна: NSFW-запрос блокируется (fail-closed), SFW — пропускается.
 */

import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { createHash } from "crypto";
import { loadEnv } from "@repo/config";
import { PrismaService } from "../prisma.service";
import { checkRules, isAdultAgeOnly, type ModerationCategory } from "./moderation-rules";

const env = loadEnv();
const AI_BASE = `http://${env.AI_HOST}:${env.AI_PORT}`;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 5000;
const SETTINGS_TTL_MS = 60 * 1000;

/**
 * Вердикт модерации. Для отказа — откуда он (rules — наш словарь, llm — наш
 * LLM-классификатор через OpenRouter, unavailable — LLM не ответила) и детали
 * для диагностики: сработавшее слово/фраза, причина и модель-классификатор.
 */
export type ModerationVerdict =
  | { allowed: true }
  | {
      allowed: false;
      category: ModerationCategory | string;
      source: "rules" | "llm" | "unavailable";
      /** Сработавшее слово/фраза (словарь — точное совпадение, LLM — её цитата). */
      match?: string;
      /** Пояснение LLM, почему заблокировано. */
      reason?: string;
      /** Модель OpenRouter, вынесшая вердикт (может быть фолбэком). */
      model?: string;
      /** Фрагмент проверенного текста вокруг совпадения. */
      context?: string;
    };

/** Фрагмент текста вокруг совпадения (без учёта регистра), чтобы было видно, из какой опции оно. */
function contextAround(text: string, match: string | undefined, radius = 60): string | undefined {
  if (!match) return undefined;
  const i = text.toLowerCase().indexOf(match.toLowerCase());
  if (i < 0) return undefined;
  const from = Math.max(0, i - radius);
  const to = Math.min(text.length, i + match.length + radius);
  return `${from > 0 ? "…" : ""}${text.slice(from, to)}${to < text.length ? "…" : ""}`;
}

function parseList(raw: string | undefined | null): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    if (Array.isArray(v)) return v.map(String).map((x) => x.trim()).filter(Boolean);
  } catch {
    /* не JSON — по строкам/запятым */
  }
  return raw.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
}

@Injectable()
export class ModerationService {
  private readonly logger = new Logger(ModerationService.name);
  private readonly cache = new Map<string, { at: number; verdict: ModerationVerdict }>();
  private settings: { at: number; blocklist: string[]; names: string[]; llm: boolean } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private async loadSettings() {
    if (this.settings && Date.now() - this.settings.at < SETTINGS_TTL_MS) return this.settings;
    const rows = await this.prisma.appSetting
      .findMany({ where: { key: { in: ["MODERATION_BLOCKLIST", "MODERATION_REAL_PERSONS", "MODERATION_LLM_ENABLED"] } } })
      .catch(() => [] as { key: string; value: string }[]);
    const get = (k: string) => rows.find((r) => r.key === k)?.value;
    this.settings = {
      at: Date.now(),
      blocklist: parseList(get("MODERATION_BLOCKLIST")),
      names: parseList(get("MODERATION_REAL_PERSONS")),
      llm: get("MODERATION_LLM_ENABLED") !== "false",
    };
    return this.settings;
  }

  private async askLlm(
    prompt: string,
  ): Promise<{ allowed: boolean; category?: string; trigger?: string; reason?: string; model?: string } | null> {
    try {
      const res = await fetch(`${AI_BASE}/ai/moderate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as Record<string, unknown>;
      if (typeof data.allowed !== "boolean") return null;
      const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
      return {
        allowed: data.allowed,
        category: str(data.category),
        trigger: str(data.trigger),
        reason: str(data.reason),
        model: str(data.model),
      };
    } catch (err) {
      this.logger.warn(`moderation LLM unavailable: ${(err as Error).message}`);
      return null;
    }
  }

  /** Проверка без исключения. Тексты (исходный и переведённый) проверяются вместе. */
  async check(
    texts: (string | undefined | null)[],
    opts: { contentMode?: "nsfw" | "sfw"; llmTexts?: (string | undefined | null)[] } = {},
  ): Promise<ModerationVerdict> {
    const parts = texts.map((t) => (t ?? "").trim()).filter(Boolean);
    if (!parts.length) return { allowed: true };
    const settings = await this.loadSettings();

    for (const text of parts) {
      const hit = checkRules(text, settings.blocklist, settings.names);
      if (hit) return { allowed: false, category: hit.category, source: "rules", match: hit.match, context: contextAround(text, hit.match) };
    }
    if (!settings.llm) return { allowed: true };

    // llmTexts — только то, что пользователь написал сам (опции каталога наши и
    // проверены словарём выше). Пусто — LLM не нужна: свободного текста нет.
    const llmParts = opts.llmTexts ? opts.llmTexts.map((t) => (t ?? "").trim()).filter(Boolean) : parts;
    if (!llmParts.length) return { allowed: true };
    const joined = llmParts.join("\n");
    const key = createHash("sha256").update(joined).digest("hex");
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.verdict;

    const llm = await this.askLlm(joined);
    if (!llm) {
      // LLM недоступна: NSFW — блок (лучше отказать, чем сгенерировать запрещённое), SFW — пропуск.
      if (opts.contentMode !== "sfw") return { allowed: false, category: "unavailable", source: "unavailable" };
      return { allowed: true };
    }
    const falseMinor = !llm.allowed && llm.category === "minor" && isAdultAgeOnly(llm.trigger);
    if (falseMinor) {
      this.logger.warn(
        `moderation LLM "minor" overridden (adult age only): model=${llm.model ?? "-"} match=${JSON.stringify(llm.trigger)} reason=${JSON.stringify(llm.reason ?? null)}`,
      );
    }
    const verdict: ModerationVerdict = llm.allowed || falseMinor
      ? { allowed: true }
      : {
          allowed: false,
          category: llm.category || "other",
          source: "llm",
          match: llm.trigger,
          reason: llm.reason,
          model: llm.model,
          context: contextAround(joined, llm.trigger),
        };
    if (this.cache.size >= CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    this.cache.set(key, { at: Date.now(), verdict });
    return verdict;
  }

  /** Бросает 400 PROMPT_FORBIDDEN, если запрос нарушает список запретов. */
  async assertAllowed(
    texts: (string | undefined | null)[],
    opts: { contentMode?: "nsfw" | "sfw"; userId?: string; kind?: string; llmTexts?: (string | undefined | null)[] } = {},
  ): Promise<void> {
    const verdict = await this.check(texts, opts);
    if (verdict.allowed) return;
    this.logger.warn(
      `generation blocked: user=${opts.userId ?? "-"} kind=${opts.kind ?? "-"} category=${verdict.category} source=${verdict.source}` +
        ` model=${verdict.model ?? "-"} match=${JSON.stringify(verdict.match ?? null)} reason=${JSON.stringify(verdict.reason ?? null)}` +
        ` texts=${JSON.stringify(texts.filter(Boolean)).slice(0, 2000)}`,
    );
    if (verdict.source === "unavailable") {
      throw new BadRequestException({
        error: "MODERATION_UNAVAILABLE",
        message: "Проверка запроса временно недоступна, попробуйте позже",
      });
    }
    // Детали — для диагностики на клиенте: кто заблокировал (наш словарь или
    // наш LLM-классификатор) и на что сработало. Нейросеть-генератор тут ещё не вызывалась.
    throw new BadRequestException({
      error: "PROMPT_FORBIDDEN",
      category: verdict.category,
      source: verdict.source,
      ...(verdict.match ? { match: verdict.match } : {}),
      ...(verdict.reason ? { reason: verdict.reason } : {}),
      ...(verdict.model ? { model: verdict.model } : {}),
      ...(verdict.context ? { context: verdict.context } : {}),
      message: "Запрос нарушает правила сервиса",
    });
  }
}
