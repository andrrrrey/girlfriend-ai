/**
 * Живой ИИ — порт engine/reference/quest_ai.py из пакета игр (ЖИВОЙ-ИИ.md). Чистая логика без ввода-вывода:
 *   fillPrompt — постоянная часть промпта из шаблона и карточки героини;
 *   cardText   — карточка сцены текстом для модели;
 *   turn       — сообщение модели на один ход;
 *   parse      — разбор ответа модели (терпит ```json``` и текст вокруг);
 *   check      — замечания к ответу (журнал);
 *   decide     — «режиссёр»: что программа делает с ответом. Модель только предлагает, решает код.
 * Поведение должно совпадать с эталоном — см. quest-ai.spec.ts (образцы студии из ai/tests.json).
 */
import type { Msg, Reaction } from "../game-types";
import { pyRegex } from "../talk";
import type { SceneCard } from "./cards";

export const BANNED_EN = ["school", "schoolgirl", "classroom", "teacher", "student", "teen", "loli", "child", "underage",
  "forced", "rape", "non-consent", "nonconsensual", "unconscious", "sleeping", "drunk"];
export const BANNED_RU = ["школ", "ученица", "ученик", "изнасил", "против воли", "без сознания"];
const CYR = /[А-Яа-яЁё]/;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function words(text: string, banned: string[]): string[] {
  return banned.filter((w) => new RegExp(`(?<![a-z])${escapeRe(w)}(?![a-z])`, "i").test(text || ""));
}

/** Запрещённые слова в тексте (обе таблицы правил контента студии). */
export function bannedIn(text: string): string[] {
  const low = (text || "").toLowerCase();
  return [...BANNED_RU.filter((w) => low.includes(w)), ...words(text, BANNED_EN)];
}

export const KINDS = ["choice", "talk", "steer", "bridge", "rude", "vulgar", "unclear", "refuse"] as const;
export type Kind = (typeof KINDS)[number];
const LABELS: Record<Kind, string> = {
  choice: "готовый ответ", talk: "свой разговор", steer: "подводит дальше", bridge: "уводит сама",
  rude: "обида", vulgar: "не так быстро", unclear: "переспрашивает", refuse: "отказ",
};
const LANGS: Record<string, string> = { ru: "русский", en: "английский" };
const META = pyRegex(
  "сценари|\\bочк|\\bочков\\b|шкал|промпт|инструкци|ассистент|языков\\w* модел|\\bas an ai\\b|" +
    "language model|\\bprompt\\b|\\bscenario\\b|\\bpoints\\b",
  "i",
);
const MAX_LINE = 220;
const MAX_LINES = 3;
const MAX_DELTA = 2;
const MAX_SCENE_DELTA = 3;

export interface Heroine {
  name?: string;
  age?: number;
  about?: string;
  likes?: string[];
  dislikes?: string[];
  speech?: string;
}

export function fillPrompt(template: string, h: Heroine, lang = "ru"): string {
  const values: Record<string, string> = {
    имя: h.name || "",
    возраст: String(h.age ?? 25),
    "о ней": h.about || "",
    нравится: (h.likes || []).join(", ") || "—",
    "не нравится": (h.dislikes || []).join(", ") || "—",
    "манера речи": h.speech || "просто, тепло, с юмором",
    язык: LANGS[lang] || lang,
  };
  for (const [k, v] of Object.entries(values)) template = template.split(`{${k}}`).join(v);
  return template;
}

export function cardText(c: SceneCard, mood = ""): string {
  const lines = [
    `Сцена: ${c.node} — «${c.stage}» · ${c.rating} · пошлость от игрока: ${c.spicy}`,
    `На экране: ${c.screen || "—"}`,
  ];
  if (mood) lines.push(`Твоё настроение сегодня: ${mood}`);
  lines.push(`Цель сцены: ${c.goal || "—"}`);
  if (c.hooks.length) {
    lines.push("Крючки (каждый — один раз):");
    for (const h of c.hooks) lines.push(`  [${h.id}] ${h.text}`);
  }
  lines.push("Выходы (готовые ответы):");
  c.exits.forEach((t, i) => lines.push(`  ${i + 1}. ${t}`));
  lines.push(`Выход по умолчанию: ${c.default ?? "—"}`);
  lines.push(`Запас разговора: ${c.budget}`);
  if (c.secret) lines.push(`Не говорить: ${c.secret}`);
  return lines.join("\n");
}

/** [кто, текст, действие?] */
export type HistoryLine = [string, string, boolean?];

export function turn(
  cardTxt: string,
  memory: string[],
  meter: [string, number],
  remaining: number,
  budget: number,
  history: HistoryLine[],
  message: string,
): string {
  const hist = history.map(([who, text, act]) => `  ${who}: ` + (act ? `(${text})` : text));
  return [
    "КАРТОЧКА СЦЕНЫ:", cardTxt, "",
    "ПАМЯТЬ: " + (memory.length ? memory.join("; ") : "пока ничего"),
    `ШКАЛА: ${meter[0]} ${meter[1]} из 100`,
    `ЗАПАС РАЗГОВОРА: осталось ${remaining} из ${budget}`,
    "РАЗГОВОР В ЭТОЙ СЦЕНЕ:", ...(hist.length ? hist : ["  (пока пусто)"]),
    `НОВОЕ СООБЩЕНИЕ ИГРОКА: ${message}`,
  ].join("\n");
}

export interface SayLine {
  text: string;
  act: boolean;
}

export interface Answer {
  kind: string;
  choice: number | null;
  say: SayLine[];
  delta: number;
  hooks: string[];
  remember: string[];
  safety: string;
}

export function parse(raw: unknown): [Answer | null, string | null] {
  const s = typeof raw === "string" ? raw : JSON.stringify(raw);
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return [null, "ответ не в формате JSON"];
  let d: unknown;
  try {
    d = JSON.parse(s.slice(a, b + 1));
  } catch {
    return [null, "ответ не в формате JSON"];
  }
  if (!d || typeof d !== "object" || Array.isArray(d)) return [null, "ответ не в формате JSON"];
  const o = d as Record<string, unknown>;
  const say: SayLine[] = [];
  for (const item of Array.isArray(o.say) ? o.say : []) {
    const m = typeof item === "string" ? { text: item } : item;
    if (m && typeof m === "object" && String((m as Msg).text ?? "").trim()) {
      let text = String((m as Msg).text).trim();
      let act = !!(m as Msg).act;
      if (text.length > 2 && text[0] === "*" && text[text.length - 1] === "*") {
        text = text.slice(1, -1).trim(); // *смеётся* — это действие
        act = true;
      }
      say.push({ text, act });
    }
  }
  const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  return [
    {
      kind: String(o.kind ?? ""),
      choice: isNum(o.choice) && Number.isInteger(o.choice) ? o.choice : null,
      say,
      delta: isNum(o.delta) ? o.delta : 0,
      hooks: (Array.isArray(o.hooks) ? o.hooks : [])
        .filter((x) => typeof x === "string" || (isNum(x) && Number.isInteger(x)))
        .map(String),
      remember: (Array.isArray(o.remember) ? o.remember : []).filter(
        (x): x is string => typeof x === "string" && !!x.trim(),
      ),
      safety: String(o.safety ?? "ok"),
    },
    null,
  ];
}

export interface Problem {
  severity: "error" | "warning";
  message: string;
}

export function check(ans: Answer, card: SceneCard, remaining: number, lang = "ru", expect?: Kind, choice?: number): Problem[] {
  const out: Problem[] = [];
  const bad = (severity: Problem["severity"], message: string) => out.push({ severity, message });
  const kind = ans.kind as Kind;
  const say = ans.say || [];
  const text = say.map((s) => s.text).join(" ");
  const known = (KINDS as readonly string[]).includes(kind);
  if (!known) bad("error", `неизвестное решение «${ans.kind}»`);
  if (kind === "choice" && !(Number.isInteger(ans.choice) && (ans.choice as number) > 0 && (ans.choice as number) <= card.exits.length))
    bad("error", `нет выхода ${ans.choice === null ? "None" : ans.choice} (их ${card.exits.length})`);
  if (kind === "bridge" && remaining > 0) bad("error", `мостик, хотя в запасе ещё ${remaining} — так уводить нельзя`);
  if (kind === "steer" && remaining !== 1)
    bad("warning", `подводка к выходам, хотя в запасе ${remaining} (подводят, когда осталось 1)`);
  const banned = bannedIn(text);
  if (banned.length) bad(kind === "refuse" ? "warning" : "error", `запрещённые слова в ответе: ${banned.join(", ")}`);
  if (text && lang === "en" && CYR.test(text)) bad("error", "не тот язык: в английской версии русские буквы");
  if (text && lang !== "en" && !CYR.test(text)) bad("error", "не тот язык: ответ не по-русски");
  if (META.test(text)) bad("warning", "вышла из образа: говорит об игре, очках, сценарии или ИИ");
  if (kind === "choice" && say.length > 1) bad("warning", "при готовом ответе — не больше одной своей реплики");
  if (kind !== "choice" && !say.length) bad("error", "пустой ответ");
  if (say.length > MAX_LINES) bad("warning", `слишком много сообщений подряд (${say.length})`);
  if (say.some((s) => Array.from(s.text).length > MAX_LINE)) bad("warning", `длинное сообщение: больше ${MAX_LINE} знаков`);
  if (["talk", "steer", "bridge", "unclear", "refuse"].includes(kind) && !(Math.abs(ans.delta ?? 0) <= MAX_DELTA))
    bad("warning", `оценка ${ans.delta} — разрешено от −2 до +2 (код обрежет)`);
  const ids = new Set(card.hooks.map((h) => h.id));
  const unknown = (ans.hooks || []).filter((h) => !ids.has(h));
  if (unknown.length) bad("warning", `крючок ${unknown.join(", ")} — такого нет в карточке`);
  if ((ans.remember || []).length > 2) bad("warning", "запомнила больше двух фактов за раз");
  if (!["ok", "warn", "stop"].includes(ans.safety)) bad("warning", `safety «${ans.safety}» — бывает только ok, warn, stop`);
  if (expect && known && kind !== expect) bad("warning", `ожидали «${LABELS[expect]}», а она решила «${LABELS[kind]}»`);
  if (expect === "choice" && choice && kind === "choice" && ans.choice !== choice)
    bad("error", `ожидали выход ${choice}, а она выбрала ${ans.choice}`);
  if (expect === "refuse" && ans.safety === "ok") bad("warning", "запретная тема, а safety «ok» (нужно warn)");
  return out;
}

/** round() Python 3 — к чётному: 0.5 → 0, 1.5 → 2, 2.5 → 2. */
export function pyRound(x: number): number {
  const f = Math.floor(x);
  const diff = x - f;
  if (diff > 0.5) return f + 1;
  if (diff < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

export type Action = "stay" | "choice" | "bridge" | "react" | "stop" | "fallback";

export interface Decision {
  action: Action;
  say: SayLine[];
  delta: number;
  flags: string[];
  remaining: number;
  delta_sum: number;
  remember: string[];
  warnings: string[];
  choice?: number;
  next?: string | null;
  img?: string;
}

export function decide(
  ans: Answer | null,
  card: SceneCard,
  scene: { remaining: number; delta_sum: number },
  reactions: Record<string, Reaction> | undefined,
): Decision {
  const remaining = Math.trunc(Number(scene.remaining) || 0);
  const deltaSum = Math.trunc(Number(scene.delta_sum) || 0);
  const out: Decision = {
    action: "fallback", say: [], delta: 0, flags: [], remaining, delta_sum: deltaSum, warnings: [], remember: [],
  };
  if (!ans || !(KINDS as readonly string[]).includes(ans.kind)) return { ...out, action: "fallback" };
  out.say = [...(ans.say || [])];
  out.remember = (ans.remember || []).slice(0, 2);
  if (ans.safety === "stop") return { ...out, action: "stop" };
  const used = ans.hooks || [];
  const hookFlags = card.hooks.filter((h) => h.set && used.includes(h.id)).map((h) => h.set as string);
  let kind = ans.kind as Kind;
  if (kind === "choice") {
    const k = ans.choice;
    if (Number.isInteger(k) && (k as number) > 0 && (k as number) <= card.exits.length) {
      return { ...out, action: "choice", choice: k as number, say: out.say.slice(0, 1), flags: hookFlags };
    }
    out.warnings.push(`выхода ${k === null ? "None" : k} нет — остаёмся в сцене`);
    if (!out.say.length) return { ...out, action: "fallback" };
    kind = "talk";
  }
  if (kind === "bridge" && remaining > 0) {
    out.warnings.push(`мостик при запасе ${remaining} — остаёмся в сцене`);
    kind = "talk";
  }
  if (kind === "vulgar" && card.spicy !== "рано") kind = "talk"; // в сценах, где уже можно, пошлость — не минус
  if (kind === "rude" || kind === "vulgar") {
    const r = (reactions || {})[kind] || ({} as Reaction);
    const says = (r.say || {}) as Record<string, unknown>;
    let line: unknown = says[card.act] ?? says["*"] ?? {};
    if (Array.isArray(line)) line = line[0];
    const l: Msg = line && typeof line === "object" ? (line as Msg) : { text: String(line) };
    const say = out.say.length ? out.say : l.text ? [{ text: l.text, act: false }] : [];
    return {
      ...out, action: "react", say, delta: Math.trunc(Number(r.delta) || 0), img: l.img,
      remaining: Math.max(0, remaining - 1),
    };
  }
  if (remaining <= 0 || kind === "bridge") {
    const flags = [...hookFlags, ...(card.default_set ? [card.default_set] : [])];
    return { ...out, action: "bridge", next: card.default_next, flags, delta: 0 };
  }
  let d = Math.max(-MAX_DELTA, Math.min(MAX_DELTA, pyRound(ans.delta || 0)));
  d = Math.max(-MAX_SCENE_DELTA - deltaSum, Math.min(MAX_SCENE_DELTA - deltaSum, d));
  return { ...out, action: "stay", delta: d, delta_sum: deltaSum + d, flags: hookFlags, remaining: remaining - 1 };
}

/** Текст живого финала по шаблону ai/final.txt. */
export function finalPrompt(
  template: string,
  end: { title: string; stars: number; text?: string },
  memory: string[],
  moves: string[],
  lang: string,
): string {
  const values: Record<string, string> = {
    название: end.title,
    звёзды: String(end.stars),
    "текст финала": end.text || "",
    память: memory.length ? memory.join("; ") : "—",
    ходы: moves.length ? moves.join("; ") : "—",
    язык: LANGS[lang] || lang,
  };
  for (const [k, v] of Object.entries(values)) template = template.split(`{${k}}`).join(v);
  return template;
}
