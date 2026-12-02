/**
 * Сборка данных проигрывателя (play.<lang>.json) для конкретного игрока.
 *
 * - Пути к медиа превращаются в полные адреса (как prefixed() в эталонном server.py).
 * - Описания кадров для генерации (positive/negative) сайту не нужны и наружу не уходят:
 *   вместо positive отдаётся одно слово атмосферы — его читает moodOf() в game.html.
 * - Без доступа к платным главам — урезанная копия: только сцены, достижимые из начала через
 *   бесплатные главы; переход в платную сцену ведёт на финал-заглушку «продолжение по подписке»;
 *   медиа платных глав вырезаны. Финалы и секреты платных глав остаются «заглушками» без текста —
 *   чтобы коллекция показывала верное число (финалы X/10) и закрытые подсказки.
 */
import type { GameManifest, Msg, PlayData, Quest, QuestNode } from "./game-types";
import { actOf } from "./talk";

export const PAYWALL_NODE = "__paywall__";
export const PAYWALL_KIND = "paywall";

const PAYWALL_TEXT: Record<string, { title: string; text: string }> = {
  ru: {
    title: "Продолжение — по подписке Premium",
    text: "Бесплатная глава закончилась. Оформи Premium, чтобы узнать, чем закончится вечер.",
  },
  en: {
    title: "To be continued with Premium",
    text: "The free chapter is over. Get Premium to find out how the evening ends.",
  },
};

/** Слово атмосферы кадра — те же правила, что moodOf() в game.html. */
export function moodWord(prompt = ""): string {
  const p = prompt.toLowerCase();
  if (p.includes("sunset")) return "sunset";
  if (p.includes("dusk")) return "dusk";
  if (p.includes("morning")) return "morning";
  if (p.includes("bedroom")) return "bedroom";
  if (p.includes("balcony")) return "balcony";
  if (p.includes("tv screen")) return "tv screen";
  const m = p.match(/living room|kitchen|hallway/);
  if (m) return m[0];
  return "day";
}

function nextsOf(n: QuestNode): string[] {
  const out: string[] = [];
  for (const c of n.choices || []) {
    out.push(c.next);
    for (const over of Object.values(c.by || {})) if (over.next) out.push(over.next);
  }
  for (const r of n.goto || []) out.push(r.next);
  if (n.next) out.push(n.next);
  return out;
}

/**
 * Сцены, открытые без оплаты: обход от начала; сцена платной главы обход обрывает.
 * Развилки, броски и финалы в главы не входят — они открыты, если до них можно дойти бесплатно.
 */
export function freeReach(q: Quest, m: GameManifest): { reach: Set<string>; cut: Set<string> } {
  const paid = new Set(m.chapters.filter((c) => !c.free).flatMap((c) => c.nodes));
  const reach = new Set<string>();
  const cut = new Set<string>();
  const stack = [q.start];
  while (stack.length) {
    const id = stack.pop() as string;
    if (reach.has(id) || !q.nodes[id]) continue;
    if (paid.has(id)) {
      cut.add(id);
      continue;
    }
    reach.add(id);
    stack.push(...nextsOf(q.nodes[id]));
  }
  return { reach, cut };
}

function msgsOf(n: QuestNode): Msg[] {
  const out: Msg[] = [...(n.say || [])];
  for (const c of n.choices || []) {
    out.push(...(c.reply || []));
    for (const over of Object.values(c.by || {})) out.push(...((over.reply as Msg[]) || []));
  }
  return out;
}

/** Кадры и реплики (для озвучки), которые видит игрок без оплаты. */
export function freeContent(q: Quest, reach: Set<string>): { shots: Set<string>; texts: Set<string> } {
  const shots = new Set<string>([q.heroine.img]);
  const texts = new Set<string>();
  const acts = new Set<string>();
  const add = (m: Msg) => {
    if (m.img) shots.add(m.img);
    if (m.text) texts.add(m.text);
  };
  for (const id of reach) {
    const n = q.nodes[id];
    msgsOf(n).forEach(add);
    if (n.stage || n.meter) acts.add(actOf(n));
  }
  // реакции на свой текст — только для актов, до которых можно дойти бесплатно
  for (const r of Object.values(q.reactions || {})) {
    for (const [act, line] of Object.entries(r.say || {})) {
      if (act !== "*" && !acts.has(act)) continue;
      if (Array.isArray(line)) line.forEach((t) => texts.add(t));
      else add(line);
    }
  }
  return { shots, texts };
}

/**
 * Пути файлов игры, открытые без оплаты (по всем языкам). Откровенные кадры (nsfw_images) сюда не попадают
 * никогда — даже если сценарий где-то сошлётся на них из бесплатной главы.
 */
export function freeMediaPaths(plays: PlayData[], m: GameManifest): Set<string> {
  const nsfw = new Set(m.nsfw_images || []);
  const out = new Set<string>();
  const add = (p?: string) => {
    if (p && !nsfw.has(p)) out.add(p);
  };
  add(m.cover);
  for (const play of plays) {
    const q = play.quest;
    const { reach } = freeReach(q, m);
    const { shots, texts } = freeContent(q, reach);
    for (const s of shots) {
      add(play.images[s]);
      (play.variants[s] || []).forEach(add);
      const v = play.videos[s];
      if (v) {
        add(v.src);
        add(v.poster);
      }
    }
    for (const [kind, files] of Object.entries(play.audio || {})) {
      if (kind === "voice") {
        for (const [text, p] of Object.entries(files)) if (texts.has(text)) add(p);
      } else Object.values(files).forEach(add); // музыка, фон, звуки — общие и безопасные
    }
  }
  return out;
}

function stripShots(q: Quest): Quest["shots"] {
  const out: Quest["shots"] = {};
  for (const [id, s] of Object.entries(q.shots || {})) out[id] = { positive: moodWord(s.positive), rating: s.rating };
  return out;
}

/** Заглушка платной сцены: финал без текста (для коллекции) и секретные ответы без текста (для счёта). */
function stubNode(n: QuestNode): QuestNode | null {
  const stub: QuestNode = {};
  if (n.end) stub.end = { kind: n.end.kind, stars: n.end.stars, title: n.end.title, hint: n.end.hint };
  const secrets = (n.choices || []).filter((c) => c.if);
  if (secrets.length) stub.choices = secrets.map((c, i) => ({ text: `#${i}`, if: c.if, next: PAYWALL_NODE }));
  return stub.end || stub.choices ? stub : null;
}

function redirect(n: QuestNode, cut: Set<string>): QuestNode {
  const to = (id: string) => (cut.has(id) ? PAYWALL_NODE : id);
  const out: QuestNode = { ...n };
  if (n.choices)
    out.choices = n.choices.map((c) => ({
      ...c,
      next: to(c.next),
      ...(c.by
        ? {
            by: Object.fromEntries(
              Object.entries(c.by).map(([f, over]) => [f, over.next ? { ...over, next: to(over.next) } : over]),
            ),
          }
        : {}),
    }));
  if (n.goto) out.goto = n.goto.map((r) => ({ ...r, next: to(r.next) }));
  if (n.next) out.next = to(n.next);
  return out;
}

export interface BuildOptions {
  /** Есть доступ к платным главам. */
  full: boolean;
  lang: string;
  /** Путь файла игры → адрес для браузера. */
  url: (path: string) => string;
  /** Пути, которые можно отдать без оплаты (для урезанной копии). */
  freePaths?: Set<string>;
}

export function buildPlay(play: PlayData, m: GameManifest, o: BuildOptions): PlayData {
  const q = play.quest;
  let quest: Quest = { ...q, shots: stripShots(q) };
  let allow = (_p: string) => true;

  if (!o.full) {
    const { reach, cut } = freeReach(q, m);
    const nodes: Record<string, QuestNode> = {};
    for (const [id, n] of Object.entries(q.nodes)) {
      if (reach.has(id)) nodes[id] = redirect(n, cut);
      else {
        const stub = stubNode(n);
        if (stub) nodes[id] = stub;
      }
    }
    const t = PAYWALL_TEXT[o.lang] || PAYWALL_TEXT.en;
    nodes[PAYWALL_NODE] = { say: [], end: { kind: PAYWALL_KIND, stars: 3, title: t.title, text: t.text, hint: "" } };
    quest = { ...quest, nodes };
    const free = o.freePaths || new Set<string>();
    allow = (p) => free.has(p);
  }

  const fix = (p?: string) => (p && !p.startsWith("/") && !p.startsWith("http") ? o.url(p) : p);
  const images: Record<string, string> = {};
  for (const [k, p] of Object.entries(play.images || {})) if (allow(p)) images[k] = fix(p) as string;
  const variants: Record<string, string[]> = {};
  for (const [k, list] of Object.entries(play.variants || {})) {
    const ok = list.filter(allow);
    if (ok.length) variants[k] = ok.map((p) => fix(p) as string);
  }
  const videos: PlayData["videos"] = {};
  for (const [k, v] of Object.entries(play.videos || {})) {
    if (!allow(v.src)) continue;
    videos[k] = { ...v, src: fix(v.src) as string, ...(v.poster ? { poster: fix(v.poster) } : {}) };
  }
  const audio: PlayData["audio"] = {};
  for (const [kind, files] of Object.entries(play.audio || {})) {
    audio[kind] = {};
    for (const [k, p] of Object.entries(files)) if (allow(p)) audio[kind][k] = fix(p) as string;
  }
  return { ...play, quest, images, variants, videos, audio };
}
