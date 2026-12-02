/**
 * Карточки сцен для живого ИИ — порт cards.resolve из engine/reference/cards.py.
 * Файл игры ai/cards.json:
 *   "общее": {акт: {"hooks": [...], "secret": "что не говорить"}}
 *   "кадры": {кадр: "что на экране"}
 *   "сцены": {узел: {"goal", "hooks", "budget", "default", "screen", "secret"}}
 * Крючок — строка или {text, set}; «default» — номер ответа сцены (с 1, по полному списку); в готовой карточке он
 * пересчитывается в номер среди видимых сейчас ответов.
 */
import type { QuestNode, Quest } from "../game-types";
import { actOf, DEFAULT_REACTIONS, shown } from "../talk";

const BUDGET: Record<string, number> = { park: 4, home: 5, bed: 8, morning: 3 };

type RawHook = string | { text?: string; set?: string };

export interface CardsFile {
  общее?: Record<string, { hooks?: RawHook[]; secret?: string }>;
  кадры?: Record<string, string>;
  сцены?: Record<string, { goal?: string; hooks?: RawHook[]; budget?: number; default?: number; screen?: string; secret?: string }>;
}

export interface Hook {
  id: string;
  text: string;
  set?: string;
}

export interface SceneCard {
  node: string;
  stage: string;
  act: string;
  shot: string | null;
  rating: string;
  spicy: "рано" | "можно";
  screen: string;
  goal: string;
  hooks: Hook[];
  exits: string[];
  default: number | null;
  default_next: string | null;
  default_set: string | null;
  budget: number;
  secret: string;
  own: boolean;
}

/** Узлы в порядке обхода от начала (story.order); недостижимые — в конце. */
export function order(q: Quest): string[] {
  const seen: string[] = [];
  const set = new Set<string>();
  const queue = [q.start];
  while (queue.length) {
    const n = queue.shift() as string;
    if (set.has(n) || !q.nodes[n]) continue;
    set.add(n);
    seen.push(n);
    const node = q.nodes[n];
    for (const c of node.choices || []) if (c.next) queue.push(c.next);
    for (const r of node.goto || []) if (r.next) queue.push(r.next);
    if (node.next) queue.push(node.next);
  }
  return [...seen, ...Object.keys(q.nodes).filter((n) => !set.has(n))];
}

const incomingCache = new WeakMap<Quest, Record<string, string | null>>();

/** Картинка, которая стоит на экране, когда игрок попадает в узел (последняя показанная перед ним). */
function incoming(q: Quest): Record<string, string | null> {
  const hit = incomingCache.get(q);
  if (hit) return hit;
  const seen: Record<string, string | null> = {};
  const setDefault = (k: string, v: string | null) => {
    if (!(k in seen)) seen[k] = v;
  };
  for (const nid of order(q)) {
    const node = q.nodes[nid];
    const imgs = (node.say || []).filter((m) => m.img).map((m) => m.img as string);
    const here = imgs.length ? imgs[imgs.length - 1] : seen[nid] ?? null;
    for (const c of node.choices || []) {
      const r = (c.reply || []).filter((m) => m.img).map((m) => m.img as string);
      setDefault(c.next, r.length ? r[r.length - 1] : here);
    }
    for (const rule of node.goto || []) setDefault(rule.next, here);
    if (node.next) setDefault(node.next, here);
  }
  incomingCache.set(q, seen);
  return seen;
}

export function screenShot(q: Quest, nid: string, flags: Set<string>): string | null {
  const imgs = (q.nodes[nid].say || []).filter((m) => m.img && shown(m, flags)).map((m) => m.img as string);
  return imgs.length ? imgs[imgs.length - 1] : incoming(q)[nid] ?? null;
}

/** Обычный ответ: без условий, не ведёт сразу к финалу, без минуса и ближе всего к нулю по очкам. */
function autoDefault(q: Quest, node: QuestNode): number {
  const ok = (node.choices || [])
    .map((c, i) => [i + 1, c] as const)
    .filter(([, c]) => !c.if && !c.unless && !q.nodes[c.next]?.end);
  if (!ok.length) return 1;
  const key = ([i, c]: (typeof ok)[number]) => [(c.delta || 0) < 0 ? 1 : 0, Math.abs(c.delta || 0), i];
  return ok.reduce((best, cur) => {
    const a = key(cur);
    const b = key(best);
    for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return a[k] < b[k] ? cur : best;
    return best;
  })[0];
}

function hooksOf(raw: RawHook[] | undefined): { text: string; set?: string }[] {
  const out: { text: string; set?: string }[] = [];
  for (const h of raw || []) {
    const o = typeof h === "string" ? { text: h } : { ...h };
    if (o.text) out.push({ text: o.text, ...(o.set ? { set: o.set } : {}) });
  }
  return out;
}

/** Готовая карточка сцены — то, что получает модель. */
export function resolve(q: Quest, nid: string, flags: Set<string>, data: CardsFile): SceneCard {
  const node = q.nodes[nid];
  const own = (data.сцены || {})[nid] || {};
  const act = actOf(node);
  const common = (data.общее || {})[act] || {};
  const shot = screenShot(q, nid, flags);
  const reactions = q.reactions || DEFAULT_REACTIONS;
  const choices = node.choices || [];
  const visible = choices.map((c, i) => [i + 1, c] as const).filter(([, c]) => shown(c, flags));
  const want = own.default || autoDefault(q, node);
  const posIdx = visible.findIndex(([i]) => i === want);
  const hooks = [...hooksOf(own.hooks), ...hooksOf(common.hooks)].map((h, k) => ({ id: `к${k + 1}`, ...h }));
  const wantChoice = want > 0 && want <= choices.length ? choices[want - 1] : null;
  return {
    node: nid,
    stage: node.stage || "",
    act,
    shot,
    rating: shot ? q.shots[shot]?.rating || "SFW" : "SFW",
    spicy: act in ((reactions.vulgar || {}).say || {}) ? "рано" : "можно",
    screen: own.screen || (data.кадры || {})[shot || ""] || "",
    goal: own.goal || "",
    hooks,
    exits: visible.map(([, c]) => c.text),
    default: posIdx >= 0 ? posIdx + 1 : null,
    default_next: wantChoice ? wantChoice.next : null,
    default_set: wantChoice?.set || null,
    budget: own.budget ?? BUDGET[act] ?? 4,
    secret: own.secret || common.secret || "",
    own: Object.keys(own).length > 0,
  };
}
