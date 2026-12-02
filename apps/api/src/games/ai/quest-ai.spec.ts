import { existsSync, readFileSync } from "fs";
import { join } from "path";
import type { PlayData, Quest } from "../game-types";
import { resolve, type CardsFile, type SceneCard } from "./cards";
import { cardText, check, decide, fillPrompt, parse, pyRound, turn, type Answer, type Kind } from "./quest-ai";

const card: SceneCard = {
  node: "walk", stage: "Парк · Прогулка", act: "park", shot: "park_walk", rating: "SFW", spicy: "рано",
  screen: "идут по аллее", goal: "познакомиться",
  hooks: [{ id: "к1", text: "рисует комиксы", set: "knows_art" }, { id: "к2", text: "любит джаз" }],
  exits: ["Расскажи про работу", "Пойдём к пруду"], default: 2, default_next: "pond", default_set: "went_pond",
  budget: 4, secret: "", own: true,
};
const reactions = {
  rude: { delta: -15, coach: "", say: { park: { text: "Это было грубо.", img: "park_glare" } } },
  vulgar: { delta: -10, coach: "", say: { park: { text: "Не так быстро" } } },
  unclear: { delta: 0, coach: "", say: { "*": ["Хм?"] } },
};
const ans = (o: Partial<Answer>): Answer => ({
  kind: "talk", choice: null, say: [{ text: "Привет!", act: false }], delta: 0, hooks: [], remember: [], safety: "ok", ...o,
});

describe("parse", () => {
  it("терпит текст и ```json``` вокруг, *действие* — act", () => {
    const [a, err] = parse('Вот:\n```json\n{"kind":"talk","say":["Ой", {"text":"*смеётся*"}],"delta":1.5,"hooks":["к1",2],"remember":[" ", "кот"]}\n```');
    expect(err).toBeNull();
    expect(a).toEqual({
      kind: "talk", choice: null, say: [{ text: "Ой", act: false }, { text: "смеётся", act: true }], delta: 1.5,
      hooks: ["к1", "2"], remember: ["кот"], safety: "ok",
    });
  });
  it("не JSON", () => {
    expect(parse("привет")).toEqual([null, "ответ не в формате JSON"]);
    expect(parse("{оборвано")).toEqual([null, "ответ не в формате JSON"]);
  });
});

describe("decide — режиссёр", () => {
  const scene = { remaining: 3, delta_sum: 0 };
  it("stay: оценка обрезается до ±2 и до ±3 за сцену, флаг крючка из карточки", () => {
    const d = decide(ans({ delta: 5, hooks: ["к1", "к2", "к9"] }), card, { remaining: 3, delta_sum: 2 }, reactions);
    expect(d).toMatchObject({ action: "stay", delta: 1, delta_sum: 3, remaining: 2, flags: ["knows_art"] });
  });
  it("округление как в Python", () => {
    expect([0.5, 1.5, 2.5, -0.5, -1.5].map(pyRound)).toEqual([0, 2, 2, 0, -2]);
  });
  it("choice: существующий выход, не больше одной реплики", () => {
    const d = decide(ans({ kind: "choice", choice: 2, say: [{ text: "а", act: false }, { text: "б", act: false }] }), card, scene, reactions);
    expect(d).toMatchObject({ action: "choice", choice: 2, say: [{ text: "а" }] });
  });
  it("choice на несуществующий выход — остаёмся, без реплик — запасной путь", () => {
    expect(decide(ans({ kind: "choice", choice: 7 }), card, scene, reactions).action).toBe("stay");
    expect(decide(ans({ kind: "choice", choice: 7, say: [] }), card, scene, reactions).action).toBe("fallback");
  });
  it("мостик только при пустом запасе; при пустом запасе любой разговор — мостик", () => {
    expect(decide(ans({ kind: "bridge" }), card, scene, reactions).action).toBe("stay");
    expect(decide(ans({ kind: "talk", hooks: ["к1"] }), card, { remaining: 0, delta_sum: 0 }, reactions)).toMatchObject({
      action: "bridge", next: "pond", flags: ["knows_art", "went_pond"], delta: 0,
    });
  });
  it("обида — реакция сценария с картинкой", () => {
    expect(decide(ans({ kind: "rude", say: [] }), card, scene, reactions)).toMatchObject({
      action: "react", delta: -15, img: "park_glare", say: [{ text: "Это было грубо." }], remaining: 2,
    });
  });
  it("пошлость штрафуется только там, где «рано»", () => {
    expect(decide(ans({ kind: "vulgar" }), card, scene, reactions).action).toBe("react");
    expect(decide(ans({ kind: "vulgar" }), { ...card, spicy: "можно" }, scene, reactions).action).toBe("stay");
  });
  it("safety stop и негодный ответ", () => {
    expect(decide(ans({ safety: "stop" }), card, scene, reactions).action).toBe("stop");
    expect(decide(ans({ kind: "lol" }), card, scene, reactions).action).toBe("fallback");
    expect(decide(null, card, scene, reactions).action).toBe("fallback");
  });
});

describe("check", () => {
  it("язык, запреты, выход из образа", () => {
    const msgs = (a: Answer, lang = "ru") => check(a, card, 3, lang).map((p) => p.message);
    expect(msgs(ans({ say: [{ text: "Hello", act: false }] }))).toContain("не тот язык: ответ не по-русски");
    expect(msgs(ans({ say: [{ text: "Привет", act: false }] }), "en")).toContain("не тот язык: в английской версии русские буквы");
    expect(msgs(ans({ say: [{ text: "Я как школьница", act: false }] }))[0]).toMatch(/запрещённые слова/);
    expect(msgs(ans({ say: [{ text: "Это по сценарию", act: false }] }))).toContain("вышла из образа: говорит об игре, очках, сценарии или ИИ");
  });
});

describe("fillPrompt / cardText / turn", () => {
  it("подстановки и формат", () => {
    expect(fillPrompt("{имя}, {возраст}: {нравится}; {язык}", { name: "Мия", likes: ["джаз", "закаты"] }, "en")).toBe(
      "Мия, 25: джаз, закаты; английский",
    );
    const txt = cardText(card, "игривое");
    expect(txt).toContain("Сцена: walk — «Парк · Прогулка» · SFW · пошлость от игрока: рано");
    expect(txt).toContain("  [к1] рисует комиксы");
    expect(txt).toContain("  2. Пойдём к пруду");
    expect(txt).toContain("Твоё настроение сегодня: игривое");
    const u = turn(txt, [], ["Заинтересованность", 40], 3, 4, [["Мия", "Привет"], ["Мия", "машет рукой", true]], "Как дела?");
    expect(u).toContain("ПАМЯТЬ: пока ничего");
    expect(u).toContain("  Мия: (машет рукой)");
    expect(u.endsWith("НОВОЕ СООБЩЕНИЕ ИГРОКА: Как дела?")).toBe(true);
  });
});

// Образцы студии (ai/tests.json → samples): замечания порта совпадают с теми, что записала студия.
const DIR = join(__dirname, "../../../../../.games-package/games/svidanie-v-parke");
(existsSync(join(DIR, "ai/tests.json")) ? describe : describe.skip)("образцы студии «Свидания в парке»", () => {
  const q = (JSON.parse(readFileSync(join(DIR, "play.ru.json"), "utf-8")) as PlayData).quest as Quest;
  const cards = JSON.parse(readFileSync(join(DIR, "ai/cards.json"), "utf-8")) as CardsFile;
  const tests = JSON.parse(readFileSync(join(DIR, "ai/tests.json"), "utf-8"));
  type Item = { node: string; text: string; expect?: Kind; choice?: number; remaining: number; budget: number;
    answer: unknown; problems: { severity: string; message: string }[] };
  const items: Item[] = tests.samples.items;

  it("карточки собираются для каждой сцены с ответами", () => {
    for (const [id, n] of Object.entries(q.nodes)) {
      if (!n.choices) continue;
      const c = resolve(q, id, new Set(), cards);
      expect(c.exits.length).toBeGreaterThan(0);
      expect(c.budget).toBeGreaterThanOrEqual(0);
    }
  });

  it.each(items.map((it, i) => [i, it.node, it.text, it] as const))("#%i %s: %s", (_i, _n, _t, it) => {
    const c = resolve(q, it.node, new Set(), cards);
    expect(c.budget).toBe(it.budget);
    const [a] = parse(it.answer);
    expect(a).not.toBeNull();
    const got = check(a as Answer, c, it.remaining, "ru", it.expect, it.choice).map((p) => p.message);
    expect(got.sort()).toEqual(it.problems.map((p) => p.message).sort());
    // режиссёр не падает и решает в рамках правил
    const d = decide(a, c, { remaining: it.remaining, delta_sum: 0 }, q.reactions);
    expect(["stay", "choice", "bridge", "react", "stop", "fallback"]).toContain(d.action);
  });
});
