/**
 * Игры-свидания: реестр (таблица games), данные проигрывателя из S3, доступ к платным главам, прогресс.
 * Файлы игры лежат в S3 под games/<id>/<version>/… — их заливает CLI import-games.ts.
 */
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { Readable } from "stream";
import { PrismaService } from "../prisma.service";
import { S3Service } from "../s3/s3.service";
import { DemoService } from "../demo/demo.service";
import type { GameManifest, PlayData } from "./game-types";
import { buildPlay, freeMediaPaths, PAYWALL_KIND } from "./play-filter";
import { mediaToken } from "./media-token";
import { understand, type HearResult } from "./talk";

export const GAME_ID = /^[a-z0-9][a-z0-9-]{0,60}$/;
export const gameKey = (id: string, version: string, path: string) => `games/${id}/${version}/${path}`;

/** Адрес файла игры для браузера (через Next api-proxy). */
export const mediaUrl = (id: string, version: string, path: string, token?: string) =>
  `/api-proxy/games/${id}/m/${version}/${path}${token ? `?t=${token}` : ""}`;

export interface GameUser {
  id: string;
  subscription: string;
  isAdult?: boolean;
  contentMode?: string;
}

export interface Collection {
  seen: string[];
  ends: string[];
  secrets: string[];
  runs: number;
}

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks);
}

@Injectable()
export class GamesService {
  private readonly logger = new Logger(GamesService.name);
  private readonly plays = new Map<string, Promise<PlayData>>();
  private readonly freePaths = new Map<string, Promise<Set<string>>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3Service,
    private readonly demo: DemoService,
  ) {}

  /** Витрина: включённые игры, без откровенного. */
  async list() {
    const rows = await this.prisma.game.findMany({ where: { enabled: true }, orderBy: [{ sort: "asc" }, { id: "asc" }] });
    return Promise.all(rows.map(async (g) => {
      const m = g.manifest as unknown as GameManifest;
      // имя героини в game.json — одно (по-русски); на каждом языке оно своё в сценарии
      const names: Record<string, string> = {};
      for (const l of Object.keys(m.entry)) {
        names[l] = await this.rawPlay(g.id, g.activeVersion, m, l)
          .then((p) => p.quest.heroine.name)
          .catch(() => m.heroine.name);
      }
      return {
        id: g.id,
        version: g.activeVersion,
        title: m.title,
        heroine: { name: names, age: m.heroine.age },
        langs: m.langs,
        views: m.views,
        rating: m.rating,
        cover: mediaUrl(g.id, g.activeVersion, m.cover),
        chapters: m.chapters.map((c) => ({ id: c.id, title: c.title, free: c.free })),
        stats: { endings: m.stats?.endings, scenes: m.stats?.scenes, images: m.stats?.images, videos: m.stats?.videos },
      };
    }));
  }

  async game(id: string, onlyEnabled = true) {
    if (!GAME_ID.test(id)) throw new NotFoundException("Игра не найдена");
    const g = await this.prisma.game.findUnique({ where: { id } });
    if (!g || (onlyEnabled && !g.enabled)) throw new NotFoundException("Игра не найдена");
    return { ...g, manifest: g.manifest as unknown as GameManifest };
  }

  /** Игры 18+: несовершеннолетним и в режиме SFW — нельзя. Гость подтверждает возраст в окне проигрывателя. */
  assertAdult(user: GameUser | null) {
    if (!user) return;
    if (user.isAdult === false) throw new ForbiddenException({ error: "GAME_ADULT_ONLY" });
    if (user.contentMode === "sfw") throw new ForbiddenException({ error: "GAME_NSFW_MODE" });
  }

  hasFullAccess(user: GameUser | null): boolean {
    return !!user && this.demo.isPaid(user.subscription);
  }

  private async readJson<T>(key: string): Promise<T> {
    const { body } = await this.s3.getObject(key);
    return JSON.parse((await readAll(body)).toString("utf-8")) as T;
  }

  /** Сценарий игры целиком (для сервера: «свой текст», живой ИИ) — наружу как есть не отдаётся. */
  rawPlayFor(id: string, version: string, m: GameManifest, lang: string): Promise<PlayData> {
    return this.rawPlay(id, version, m, lang);
  }

  private rawPlay(id: string, version: string, m: GameManifest, lang: string): Promise<PlayData> {
    const l = m.entry[lang] ? lang : m.entry.ru ? "ru" : Object.keys(m.entry)[0];
    const k = `${id}@${version}:${l}`;
    let p = this.plays.get(k);
    if (!p) {
      p = this.readJson<PlayData>(gameKey(id, version, m.entry[l]));
      p.catch(() => this.plays.delete(k));
      this.plays.set(k, p);
    }
    return p;
  }

  /** Пути, открытые без оплаты, по всем языкам версии (кешируется на версию). */
  freeMedia(id: string, version: string, m: GameManifest): Promise<Set<string>> {
    const k = `${id}@${version}`;
    let p = this.freePaths.get(k);
    if (!p) {
      p = Promise.all(Object.keys(m.entry).map((l) => this.rawPlay(id, version, m, l))).then((plays) =>
        freeMediaPaths(plays, m),
      );
      p.catch(() => this.freePaths.delete(k));
      this.freePaths.set(k, p);
    }
    return p;
  }

  async play(id: string, lang: string, user: GameUser | null): Promise<PlayData & { access: "full" | "free" }> {
    const g = await this.game(id);
    this.assertAdult(user);
    const v = g.activeVersion;
    const m = g.manifest;
    const full = this.hasFullAccess(user);
    const raw = await this.rawPlay(id, v, m, lang);
    const token = full ? mediaToken(id, v) : undefined;
    const data = buildPlay(raw, m, {
      full,
      lang: raw.lang || lang,
      url: (p) => mediaUrl(id, v, p, token),
      freePaths: full ? undefined : await this.freeMedia(id, v, m),
    });
    return { ...data, access: full ? "full" : "free" };
  }

  async hear(id: string, body: { node?: unknown; text?: unknown; flags?: unknown; lang?: unknown }): Promise<HearResult> {
    const g = await this.game(id);
    const lang = typeof body.lang === "string" ? body.lang : "ru";
    const q = (await this.rawPlay(id, g.activeVersion, g.manifest, lang)).quest;
    const node = typeof body.node === "string" ? body.node : "";
    const text = typeof body.text === "string" ? body.text : "";
    if (!Object.prototype.hasOwnProperty.call(q.nodes, node) || !q.nodes[node].choices || !text.trim()) {
      throw new BadRequestException("нужны node и text");
    }
    const flags = new Set(Array.isArray(body.flags) ? body.flags.filter((f): f is string => typeof f === "string") : []);
    return understand(q, node, text.slice(0, 500), flags);
  }

  /** Можно ли отдать файл игры: только media/…; платное — по подписи. Версия может быть и предыдущей. */
  async mediaAllowed(id: string, version: string, path: string, signed: boolean): Promise<boolean> {
    if (!path.startsWith("media/") || path.includes("..") || path.includes("\\")) return false;
    const g = await this.game(id);
    if (version !== g.activeVersion && version !== g.prevVersion) return false;
    if (signed) return true;
    // список бесплатного считается по манифесту активной версии; для предыдущей — только по подписи
    if (version !== g.activeVersion) return false;
    return (await this.freeMedia(id, version, g.manifest)).has(path);
  }

  // ─── Прогресс (коллекция проигрывателя) ───────────────────────

  async getProgress(userId: string, gameId: string): Promise<Collection> {
    const row = await this.prisma.gameProgress.findUnique({ where: { userId_gameId: { userId, gameId } } });
    return normalize(row?.collection);
  }

  /** Сливает коллекцию с сохранённой: открытое на одном устройстве не теряется на другом. */
  async saveProgress(userId: string, gameId: string, incoming: unknown): Promise<Collection> {
    await this.game(gameId);
    const cur = await this.getProgress(userId, gameId);
    const inc = normalize(incoming);
    const merged: Collection = {
      seen: union(cur.seen, inc.seen),
      ends: union(cur.ends, inc.ends),
      secrets: union(cur.secrets, inc.secrets),
      runs: Math.max(cur.runs, inc.runs),
    };
    await this.prisma.gameProgress.upsert({
      where: { userId_gameId: { userId, gameId } },
      create: { userId, gameId, collection: merged as object },
      update: { collection: merged as object },
    });
    return merged;
  }

  // ─── Админка ──────────────────────────────────────────────────

  async adminList() {
    const rows = await this.prisma.game.findMany({
      orderBy: [{ sort: "asc" }, { id: "asc" }],
      include: { _count: { select: { progress: true } } },
    });
    return rows.map((g) => {
      const m = g.manifest as unknown as GameManifest;
      return {
        id: g.id,
        title: g.title,
        activeVersion: g.activeVersion,
        prevVersion: g.prevVersion,
        enabled: g.enabled,
        sort: g.sort,
        importedAt: g.importedAt,
        exportedAt: m.exported_at ?? null,
        heroine: m.heroine,
        chapters: m.chapters.map((c) => ({ id: c.id, title: c.title, free: c.free, nodes: c.nodes.length })),
        stats: m.stats,
        cover: mediaUrl(g.id, g.activeVersion, m.cover),
        players: g._count.progress,
      };
    });
  }

  async adminUpdate(id: string, dto: { enabled?: boolean; sort?: number }) {
    await this.game(id, false);
    await this.prisma.game.update({
      where: { id },
      data: {
        ...(typeof dto.enabled === "boolean" ? { enabled: dto.enabled } : {}),
        ...(Number.isInteger(dto.sort) ? { sort: dto.sort } : {}),
      },
    });
    return { ok: true };
  }
}

const MAX_ITEMS = 2000;
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 500).slice(0, MAX_ITEMS) : [];

function normalize(v: unknown): Collection {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const runs = Number(o.runs);
  return {
    seen: strings(o.seen),
    ends: strings(o.ends).filter((k) => k !== PAYWALL_KIND), // заглушка «продолжение платно» — не финал
    secrets: strings(o.secrets),
    runs: Number.isFinite(runs) && runs > 0 ? Math.min(Math.floor(runs), 1_000_000) : 0,
  };
}

const union = (a: string[], b: string[]) => [...new Set([...a, ...b])].slice(0, MAX_ITEMS);
