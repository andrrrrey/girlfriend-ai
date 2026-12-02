/**
 * Живой ИИ в режиме «свой текст» (ЖИВОЙ-ИИ.md пакета): один ход и живой финал.
 * Карточка сцены → запрос → модель (через ai-сервис, /ai/text/completion) → разбор → проверка → решение кода.
 * Модель только предлагает — решает decide(); при любой неудаче — запасной путь talk.understand.
 *
 * Настройки (AppSetting, админка → «Игры-свидания: живой ИИ»):
 *   GAMES_AI_ENABLED    true | false (по умолчанию false)
 *   GAMES_AI_MODEL      модель OpenRouter (нужен OPENROUTER_API_KEY), пусто — DEFAULT_MODEL
 *   GAMES_AI_ACCESS     users | premium | all — кому включён живой ИИ (по умолчанию users)
 *   GAMES_AI_TIMEOUT_MS сколько ждать модель, мс (по умолчанию 4000; дольше — запасной путь)
 */
import { ForbiddenException, HttpException, Injectable, Logger } from "@nestjs/common";
import type { Readable } from "stream";
import { PrismaService } from "../../prisma.service";
import { S3Service } from "../../s3/s3.service";
import { AI_BASE } from "../../conversation/ai-client";
import { GamesService, gameKey, type GameUser } from "../games.service";
import { freeReach } from "../play-filter";
import { DEFAULT_REACTIONS, understand, type HearResult } from "../talk";
import type { Msg, Quest } from "../game-types";
import { resolve, type CardsFile } from "./cards";
import { bannedIn, cardText, check, decide, finalPrompt, parse, turn, type Decision, type HistoryLine } from "./quest-ai";

export const DEFAULT_MODEL = "mistralai/mistral-small-3.2-24b-instruct";
const SETTINGS_TTL_MS = 30_000;
const MAX_MEMORY = 12;
const MAX_HISTORY = 24;
const RATE_PER_MIN = 20;

interface AiSettings {
  enabled: boolean;
  model: string;
  access: "users" | "premium" | "all";
  timeoutMs: number;
}

interface AiFiles {
  prompts: Record<string, string>;
  final: string;
  cards: CardsFile;
}

export interface AiTurnBody {
  lang?: unknown;
  node?: unknown;
  flags?: unknown;
  shot?: unknown;
  memory?: unknown;
  history?: unknown;
  remaining?: unknown;
  delta_sum?: unknown;
  meter_value?: unknown;
  text?: unknown;
}

export type AiTurnResult =
  | (Decision & { ai: true; budget: number })
  | { ai: boolean; action: "fallback"; fallback: HearResult; reason?: string };

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const strList = (v: unknown, n: number, max: number) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).slice(-n).map((x) => x.slice(0, max)) : [];

async function readText(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks).toString("utf-8");
}

@Injectable()
export class GamesAiService {
  private readonly logger = new Logger(GamesAiService.name);
  private settingsCache: { at: number; value: AiSettings } | null = null;
  private readonly files = new Map<string, Promise<AiFiles>>();
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3Service,
    private readonly games: GamesService,
  ) {}

  async settings(): Promise<AiSettings> {
    if (this.settingsCache && Date.now() - this.settingsCache.at < SETTINGS_TTL_MS) return this.settingsCache.value;
    const rows = await this.prisma.appSetting.findMany({
      where: { key: { in: ["GAMES_AI_ENABLED", "GAMES_AI_MODEL", "GAMES_AI_ACCESS", "GAMES_AI_TIMEOUT_MS"] } },
    });
    const get = (k: string) => rows.find((r) => r.key === k)?.value?.trim() || "";
    const access = get("GAMES_AI_ACCESS");
    const timeout = Number(get("GAMES_AI_TIMEOUT_MS"));
    const value: AiSettings = {
      enabled: get("GAMES_AI_ENABLED") === "true",
      model: get("GAMES_AI_MODEL") || DEFAULT_MODEL,
      access: access === "premium" || access === "all" ? access : "users",
      timeoutMs: Number.isFinite(timeout) && timeout >= 1000 ? Math.min(timeout, 30_000) : 4000,
    };
    this.settingsCache = { at: Date.now(), value };
    return value;
  }

  /** Включён ли живой ИИ для этого игрока (проигрыватель узнаёт это из /play). */
  async availableFor(user: GameUser | null): Promise<boolean> {
    const s = await this.settings();
    if (!s.enabled) return false;
    if (s.access === "all") return true;
    if (!user) return false;
    return s.access === "users" || this.games.hasFullAccess(user);
  }

  private aiFiles(id: string, version: string, langs: string[]): Promise<AiFiles> {
    const k = `${id}@${version}`;
    let p = this.files.get(k);
    if (!p) {
      const read = async (path: string) => readText((await this.s3.getObject(gameKey(id, version, path))).body);
      p = (async () => {
        const prompts: Record<string, string> = {};
        for (const l of langs) prompts[l] = await read(`ai/prompt.${l}.txt`);
        return { prompts, final: await read("ai/final.txt"), cards: JSON.parse(await read("ai/cards.json")) as CardsFile };
      })();
      p.catch(() => this.files.delete(k));
      this.files.set(k, p);
    }
    return p;
  }

  /** Не больше RATE_PER_MIN ходов в минуту на игрока: модель платная. */
  private rateLimit(key: string) {
    const now = Date.now();
    const list = (this.hits.get(key) || []).filter((t) => now - t < 60_000);
    if (list.length >= RATE_PER_MIN) throw new HttpException({ error: "GAME_AI_RATE_LIMIT" }, 429);
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (!v.some((t) => now - t < 60_000)) this.hits.delete(k);
  }

  private async callModel(model: string, system: string, prompt: string, timeoutMs: number): Promise<string> {
    const res = await fetch(`${AI_BASE}/ai/text/completion`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ system, prompt, model, maxTokens: 600, temperature: 0.8 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`AI ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
    return ((await res.json()) as { content?: string }).content || "";
  }

  /** Сцена, доступная игроку: без Premium — только бесплатные главы (иначе карточка выдала бы платный сюжет). */
  private async scene(id: string, lang: string, node: string, user: GameUser | null) {
    const g = await this.games.game(id);
    this.games.assertAdult(user);
    const l = g.manifest.entry[lang] ? lang : "ru";
    const play = await this.games.rawPlayFor(id, g.activeVersion, g.manifest, l);
    const q = play.quest;
    if (!Object.prototype.hasOwnProperty.call(q.nodes, node)) throw new ForbiddenException({ error: "GAME_NODE" });
    if (!this.games.hasFullAccess(user) && !freeReach(q, g.manifest).reach.has(node)) {
      throw new ForbiddenException({ error: "GAME_NODE_LOCKED" });
    }
    return { g, q, lang: l };
  }

  async turn(id: string, body: AiTurnBody, user: GameUser | null, clientKey: string): Promise<AiTurnResult> {
    const node = str(body.node, 80);
    const text = str(body.text, 500).trim();
    const { g, q, lang } = await this.scene(id, str(body.lang, 4) || "ru", node, user);
    if (!q.nodes[node].choices || !text) throw new ForbiddenException({ error: "GAME_NODE" });
    const flags = new Set(strList(body.flags, 200, 80));
    const fallback = (reason: string, ai = true): AiTurnResult => ({
      ai, action: "fallback", reason, fallback: understand(q, node, text, flags),
    });

    if (!(await this.availableFor(user))) return fallback("off", false);
    this.rateLimit(user?.id || clientKey);
    const s = await this.settings();
    let files: AiFiles;
    try {
      files = await this.aiFiles(id, g.activeVersion, Object.keys(g.manifest.entry));
    } catch {
      return fallback("no_ai_files");
    }

    const card = resolve(q, node, flags, files.cards);
    const shot = str(body.shot, 80);
    if (shot && files.cards.кадры?.[shot]) card.screen = files.cards.кадры[shot];
    const remaining = Number.isInteger(body.remaining) ? Math.max(0, Math.min(card.budget, body.remaining as number)) : card.budget;
    const deltaSum = Number.isInteger(body.delta_sum) ? (body.delta_sum as number) : 0;
    const meter = q.nodes[node].meter || "";
    const meterLabel = (q as Quest & { meters?: Record<string, { label?: string }> }).meters?.[meter]?.label || meter;
    const moods = ((q as Quest & { moods?: Record<string, string> }).moods || {}) as Record<string, string>;
    const mood = Object.keys(moods).find((f) => flags.has(f));
    const history: HistoryLine[] = (Array.isArray(body.history) ? body.history : [])
      .slice(-MAX_HISTORY)
      .filter((h): h is unknown[] => Array.isArray(h) && typeof h[0] === "string" && typeof h[1] === "string")
      .map((h) => [String(h[0]).slice(0, 40), String(h[1]).slice(0, 500), !!h[2]]);
    const memory = strList(body.memory, MAX_MEMORY, 200);

    const message = turn(
      cardText(card, mood ? moods[mood] : ""),
      memory,
      [meterLabel, Math.max(0, Math.min(100, Number(body.meter_value) || 0))],
      remaining,
      card.budget,
      history,
      text,
    );

    let raw: string;
    const t0 = Date.now();
    try {
      raw = await this.callModel(s.model, files.prompts[lang] || files.prompts.ru, message, s.timeoutMs);
    } catch (e) {
      this.logger.warn(`games ai ${id}/${node}: модель не ответила (${(e as Error).name}, ${Date.now() - t0} мс)`);
      return fallback("model");
    }
    const [ans, err] = parse(raw);
    if (!ans) {
      this.logger.warn(`games ai ${id}/${node}: ${err}`);
      return fallback("parse");
    }
    const problems = check(ans, card, remaining, lang);
    if (problems.length) {
      this.logger.warn(`games ai ${id}/${node} ${ans.kind}: ${problems.map((p) => `${p.severity}: ${p.message}`).join("; ")}`);
    }
    const d = decide(ans, card, { remaining, delta_sum: deltaSum }, q.reactions);
    if (d.action === "fallback") return fallback("decide");

    // Страж: ответ с запретным не показываем — реакция «не поняла» из сценария.
    const shownText = d.say.map((x) => x.text).join(" ");
    if (bannedIn(shownText).length) {
      const r = (q.reactions || DEFAULT_REACTIONS).unclear;
      const line = (r.say[card.act] ?? r.say["*"]) as Msg | string[];
      const say = Array.isArray(line) ? line[0] : line?.text;
      return {
        ...d, ai: true, budget: card.budget, action: "react", say: say ? [{ text: say, act: false }] : [],
        delta: 0, flags: [], remember: [], remaining, delta_sum: deltaSum,
      };
    }
    // Не тот язык или пустой ответ — показывать нечего, понимаем фразу по словам. Касается только реплик модели:
    // у реакции (обида, пошлость) реплика из сценария, пустой say там законен.
    const ownLines = d.action === "stay" || d.action === "choice" || d.action === "bridge";
    const badLang = problems.some((p) => p.severity === "error" && /не тот язык/.test(p.message));
    const empty = d.action === "stay" && !d.say.length;
    if (ownLines && (badLang || empty)) return fallback("check");
    return { ...d, ai: true, budget: card.budget };
  }

  /** Живой финал: её последнее сообщение и разбор тренера. Нет ответа — {} (проигрыватель оставит текст сценария). */
  async final(
    id: string,
    body: { lang?: unknown; kind?: unknown; memory?: unknown; moves?: unknown },
    user: GameUser | null,
    clientKey: string,
  ): Promise<{ mia?: string; coach?: string }> {
    const g = await this.games.game(id);
    this.games.assertAdult(user);
    if (!(await this.availableFor(user))) return {};
    this.rateLimit(user?.id || clientKey);
    const lang = g.manifest.entry[str(body.lang, 4)] ? str(body.lang, 4) : "ru";
    const q = (await this.games.rawPlayFor(id, g.activeVersion, g.manifest, lang)).quest;
    const kind = str(body.kind, 40);
    const endEntry = Object.entries(q.nodes).find(([, n]) => n.end?.kind === kind);
    if (!endEntry) return {};
    if (!this.games.hasFullAccess(user) && !freeReach(q, g.manifest).reach.has(endEntry[0])) return {};
    const end = endEntry[1].end as { title: string; stars: number; text?: string };
    const s = await this.settings();
    try {
      const files = await this.aiFiles(id, g.activeVersion, Object.keys(g.manifest.entry));
      const prompt = finalPrompt(files.final, end, strList(body.memory, MAX_MEMORY, 200), strList(body.moves, 30, 300), lang);
      const raw = await this.callModel(s.model, files.prompts[lang] || files.prompts.ru, prompt, s.timeoutMs * 2);
      const a = raw.indexOf("{");
      const b = raw.lastIndexOf("}");
      const o = JSON.parse(raw.slice(a, b + 1)) as { mia?: unknown; coach?: unknown };
      const mia = typeof o.mia === "string" ? o.mia.trim().slice(0, 800) : "";
      const coach = typeof o.coach === "string" ? o.coach.trim().slice(0, 800) : "";
      const cyr = /[А-Яа-яЁё]/.test(mia + coach);
      if (!mia || bannedIn(mia + " " + coach).length || (lang === "en" ? cyr : !cyr)) return {};
      return { mia, ...(coach ? { coach } : {}) };
    } catch (e) {
      this.logger.warn(`games ai final ${id}/${kind}: ${(e as Error).message?.slice(0, 120)}`);
      return {};
    }
  }
}
