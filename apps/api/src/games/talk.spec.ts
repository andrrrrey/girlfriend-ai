import { existsSync, readFileSync } from "fs";
import { join } from "path";
import type { PlayData, Quest } from "./game-types";
import { norm, pyRegex, understand } from "./talk";

describe("pyRegex — Python-регулярки сценария в JS", () => {
  it("\\b работает на кириллице", () => {
    expect(pyRegex("\\bроз").test("красные розы")).toBe(true);
    expect(pyRegex("\\bроз").test("мороз")).toBe(false);
    expect(pyRegex("\\bхай\\b").test("хай как дела")).toBe(true);
    expect(pyRegex("\\bхай\\b").test("хайп")).toBe(false);
    expect(pyRegex("узнал\\b").test("я узнал")).toBe(true);
    expect(pyRegex("узнал\\b").test("узнала")).toBe(false);
  });

  it("\\w — буквы любого алфавита, классы и группы не ломаются", () => {
    expect(pyRegex("\\w+ка").test("сумка")).toBe(true);
    expect(pyRegex("прост[и ]").test("прости меня")).toBe(true);
    expect(pyRegex("туп(ая|ица)").test("тупица")).toBe(true);
  });
});

describe("norm", () => {
  it("нижний регистр, ё→е, без знаков, кроме ? и *", () => {
    expect(norm("  Привет!!! Ёжик, как ты?  ")).toBe("привет ежик как ты?");
  });
});

const mini: Quest = {
  id: "mini",
  start: "meet",
  heroine: { name: "Мия", age: 25, img: "a" },
  shots: {},
  nodes: {
    meet: {
      stage: "Парк · Встреча",
      meter: "interest",
      choices: [
        { text: "Это тебе 💐", delta: 7, next: "x", hear: ["красив|выглядишь", "цвет|букет|\\bроз|это тебе"] },
        { text: "Привет! Давно ждёшь?", delta: 4, next: "x", hear: ["~привет", "давно жд|ждешь"] },
        { text: "Сорри, опоздал", delta: -7, next: "x", hear: ["опозд", "сорри"] },
        { text: "Секрет", delta: 9, next: "x", if: "knows", hear: ["секрет"] },
      ],
    },
    x: { end: { kind: "good", stars: 5, title: "Хорошо" } },
  },
  reactions: {
    rude: { delta: -15, coach: "грубо", say: { park: { text: "Это было грубо.", img: "glare" } } },
    vulgar: { delta: -10, coach: "рано", say: { park: { text: "Не так быстро" } } },
    unclear: { delta: 0, coach: "не поняла", say: { "*": ["Хм?", "Ты о чём?"] } },
  },
};

describe("understand (порт talk.understand)", () => {
  const none = new Set<string>();

  it("засчитывает ответ по словам", () => {
    const r = understand(mini, "meet", "Привет! Ты прекрасно выглядишь, это тебе цветы", none);
    expect(r).toMatchObject({ kind: "choice", index: 0, react: null });
    expect(r.score).toBeGreaterThanOrEqual(3);
  });

  it("лёгкое слово засчитывается вместе с общими словами ответа", () => {
    expect(understand(mini, "meet", "привет", none)).toMatchObject({ kind: "choice", index: 1 });
  });

  it("непонятное — героиня переспрашивает", () => {
    const r = understand(mini, "meet", "абракадабра", none);
    expect(r.kind).toBe("unclear");
    expect(r.react?.say[0].text).toMatch(/Хм\?|Ты о чём\?/);
  });

  it("грубость — реакция со штрафом", () => {
    const r = understand(mini, "meet", "ты дура", none);
    expect(r).toMatchObject({ kind: "rude", index: null, react: { delta: -15, say: [{ text: "Это было грубо.", img: "glare" }] } });
  });

  it("пошлость раньше времени", () => {
    expect(understand(mini, "meet", "покажи грудь", none).kind).toBe("vulgar");
  });

  it("плохой ответ сценария важнее реакции на грубость", () => {
    expect(understand(mini, "meet", "сорри, опоздал, отвали", none)).toMatchObject({ kind: "choice", index: 2 });
  });

  it("индекс — среди видимых ответов; скрытые флагом не участвуют", () => {
    expect(understand(mini, "meet", "расскажу секрет секрет", none).kind).toBe("unclear");
    const r = understand(mini, "meet", "расскажу секрет", new Set(["knows"]));
    expect(r).toMatchObject({ kind: "choice", index: 3 });
  });
});

// Проверка на настоящей игре, если пакет распакован в корень репозитория (.games-package, в git не попадает).
const PKG = join(__dirname, "../../../../.games-package/games/svidanie-v-parke/play.ru.json");
(existsSync(PKG) ? describe : describe.skip)("understand на «Свидании в парке»", () => {
  const play = JSON.parse(readFileSync(PKG, "utf-8")) as PlayData;
  const q = play.quest;

  it("приёмка п. 8.6: цветы на первой сцене", () => {
    const r = understand(q, "meet", "Привет! Ты прекрасно выглядишь, это тебе цветы", new Set());
    expect(r.kind).toBe("choice");
    expect(q.nodes.meet.choices?.[r.index as number].text).toMatch(/💐/);
  });

  it("опоздание", () => {
    const r = understand(q, "meet", "извини, опоздал, жуткие пробки", new Set());
    expect(q.nodes.meet.choices?.[r.index as number].text).toMatch(/опоздал/);
  });

  it("все выражения hear компилируются", () => {
    for (const n of Object.values(q.nodes)) for (const c of n.choices || []) for (const p of c.hear || []) {
      expect(() => pyRegex(p.replace(/^~+/, ""))).not.toThrow();
    }
  });
});
