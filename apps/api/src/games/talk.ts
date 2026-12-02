/**
 * «Свой текст» без ИИ — порт engine/reference/talk.py (+ story.shown / visible) из пакета игр.
 * По свободному тексту игрока выбирает готовый ответ сцены по выражениям choice.hear.
 * Поведение должно совпадать с эталоном на Python — см. talk.spec.ts.
 */
import type { Choice, Msg, Quest, QuestNode, Reaction } from "./game-types";

// Python-регулярки сценария Unicode-осознанные (\w, \b по буквам кириллицы), а в JS \w и \b — только ASCII.
const W = "\\p{L}\\p{N}_";
const SYNTAX = "^$\\.*+?()[]{}|/-";
const reCache = new Map<string, RegExp>();

/** Переводит Python-регулярку в эквивалентную JS (флаг u): \w, \W, \b, \B, \d — по Юникоду. */
export function pyRegex(src: string, flags = ""): RegExp {
  const hit = reCache.get(flags + "/" + src);
  if (hit) return hit;
  let out = "";
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length) {
      const n = src[++i];
      if (n === "w") out += inClass ? W : `[${W}]`;
      else if (n === "W") out += inClass ? "\\W" : `[^${W}]`;
      else if (n === "d") out += "\\p{Nd}";
      else if (n === "b" && !inClass) out += `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`;
      else if (n === "B" && !inClass) out += `(?:(?<=[${W}])(?=[${W}])|(?<![${W}])(?![${W}]))`;
      else if (/[A-Za-z0-9]/.test(n)) out += "\\" + n;
      else out += SYNTAX.includes(n) ? "\\" + n : n; // в режиме u лишние экранирования запрещены
      continue;
    }
    if (ch === "[" && !inClass) inClass = true;
    else if (ch === "]" && inClass) inClass = false;
    out += ch;
  }
  const re = new RegExp(out, "u" + flags);
  reCache.set(flags + "/" + src, re);
  return re;
}

const RUDE = pyRegex("дур[аы]|идиот|туп(ая|ица)|заткн|шлюх|\\bсук[аи]\\b|отвали|бесишь|уродин|страшная|овца|коза\\b");
const VULGAR = pyRegex("трах|\\bсекс|сись|жоп|\\bчлен|киск|минет|отсос|конч[аиу]|раздевайся|голая|трус|грудь|попк");
const STOP = new Set([
  "тебя", "тебе", "меня", "мне", "это", "этот", "эта", "что", "как", "так", "тоже", "если", "когда", "очень",
  "просто", "только", "давай", "ещё", "еще", "уже", "чтобы", "будет", "будем", "хочу", "можно", "твой",
  "твоя", "твои", "свои", "есть", "нет", "вот", "там", "тут", "она", "его", "её", "ее",
]);
const MIN_SCORE = 3;

export const DEFAULT_REACTIONS: Record<string, Reaction> = {
  rude: { delta: -15, coach: "Грубость — мгновенный минус.", say: { "*": { text: "Это было грубо. 😐" } } },
  vulgar: {
    delta: -10,
    coach: "Пошлость раньше времени отталкивает.",
    say: { park: { text: "Эээ… не так быстро 😳" }, home: { text: "Эээ… не так быстро 😳" } },
  },
  unclear: { delta: 0, coach: "Мия не поняла. Попробуй сказать иначе.", say: { "*": ["Хм… ты о чём? 🙂"] } },
};

export function shown(item: { if?: string; unless?: string }, flags: Set<string>): boolean {
  return (!item.if || flags.has(item.if)) && (!item.unless || !flags.has(item.unless));
}

export function resolveChoice(c: Choice, flags: Set<string>): Choice {
  for (const [flag, over] of Object.entries(c.by || {})) {
    if (flags.has(flag)) {
      const { by: _by, ...rest } = c;
      return { ...rest, ...over } as Choice;
    }
  }
  return c;
}

export function visible(node: QuestNode, flags: Set<string>): Choice[] {
  return (node.choices || []).filter((c) => shown(c, flags)).map((c) => resolveChoice(c, flags));
}

export function norm(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}_?*\s]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

const chars = (s: string) => Array.from(s);

function stems(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.match(/[\p{L}\p{N}_]+/gu) || []) {
    const cs = chars(w);
    if (cs.length >= 4 && !STOP.has(w)) out.add(cs.slice(0, 5).join(""));
  }
  return out;
}

/** Акт сцены по её названию: от него зависят реакции героини. */
export function actOf(node: QuestNode): string {
  const stage = node.stage || "";
  if (stage.startsWith("Парк")) return "park";
  if (stage.startsWith("Утро")) return "morning";
  if (stage.startsWith("Спальня") || node.meter === "pleasure") return "bed";
  return "home";
}

/** Совпадения со словами ответа: обычное выражение — 3, «лёгкое» (с ~ впереди) — 2; учитываются три лучших. */
export function hearScore(choice: Choice, text: string): number {
  const weights = (choice.hear || [])
    .filter((p) => pyRegex(p.replace(/^~+/, "")).test(text))
    .map((p) => (p.startsWith("~") ? 2 : 3));
  return weights
    .sort((a, b) => b - a)
    .slice(0, 3)
    .reduce((a, b) => a + b, 0);
}

function score(choice: Choice, text: string): number {
  const a = stems(text);
  let common = 0;
  for (const s of stems(norm(choice.text))) if (a.has(s)) common++;
  return hearScore(choice, text) + Math.min(common, 2);
}

export interface HearResult {
  kind: "choice" | "unclear" | "rude" | "vulgar";
  index: number | null;
  score: number;
  react: { say: Msg[]; delta: number; coach: string } | null;
}

/** → {kind, index (среди видимых ответов), score, react} — как talk.understand. */
export function understand(q: Quest, nodeId: string, text: string, flags: Set<string>): HearResult {
  const node = q.nodes[nodeId];
  const choices = visible(node, flags);
  const t = norm(text);
  const scores = choices.map((c) => score(c, t));
  // при равенстве побеждает ответ с более весомыми совпадениями; при полном равенстве — первый
  let best: number | null = null;
  for (let i = 0; i < choices.length; i++) {
    if (best === null) {
      best = i;
      continue;
    }
    const hi = hearScore(choices[i], t);
    const hb = hearScore(choices[best], t);
    if (scores[i] > scores[best] || (scores[i] === scores[best] && hi > hb)) best = i;
  }
  const act = actOf(node);
  const fits = best !== null && scores[best] >= MIN_SCORE;
  const badFit = fits && (choices[best as number].delta || 0) < 0; // у сценария есть своя реакция на плохой ход
  const reactions = q.reactions || DEFAULT_REACTIONS;

  const react = (kind: "rude" | "vulgar" | "unclear"): HearResult => {
    const r = reactions[kind];
    let line = (r.say[act] ?? r.say["*"]) as Msg | string[];
    if (Array.isArray(line)) {
      // «не поняла» — несколько вариантов, чтобы не повторяться
      let sum = 0;
      for (const ch of chars(t)) sum += ch.codePointAt(0) as number;
      line = { text: line[sum % line.length] };
    }
    return {
      kind,
      index: null,
      score: fits ? scores[best as number] : 0,
      react: { say: [{ ...(line as Msg) }], delta: r.delta, coach: r.coach },
    };
  };

  if (RUDE.test(t) && !badFit) return react("rude");
  if (VULGAR.test(t) && act in reactions.vulgar.say && !badFit) return react("vulgar");
  if (fits) return { kind: "choice", index: best, score: scores[best as number], react: null };
  return react("unclear");
}
