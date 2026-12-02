import { existsSync, readFileSync } from "fs";
import { join } from "path";
import type { GameManifest, PlayData } from "./game-types";
import { buildPlay, freeMediaPaths, freeReach, moodWord, PAYWALL_KIND, PAYWALL_NODE } from "./play-filter";
import { checkMediaToken, mediaToken } from "./media-token";

const manifest = {
  id: "g",
  version: "vabc123",
  cover: "media/img/a.webp",
  entry: { ru: "play.ru.json" },
  nsfw_images: ["media/img/n.webp"],
  chapters: [
    { id: "park", title: { ru: "Парк" }, free: true, nodes: ["meet"] },
    { id: "home", title: { ru: "Дом" }, free: false, nodes: ["door"] },
  ],
} as unknown as GameManifest;

const play: PlayData = {
  lang: "ru",
  quest: {
    id: "q",
    start: "mood",
    heroine: { name: "Мия", age: 25, img: "a" },
    shots: {
      a: { positive: "park at sunset", negative: "x", rating: "SFW" },
      n: { positive: "bedroom, nude", negative: "y", rating: "NSFW" },
    },
    nodes: {
      mood: { roll: ["m1", "m2"], next: "meet" },
      meet: {
        stage: "Парк · Встреча",
        say: [{ text: "Привет", img: "a" }],
        choices: [
          { text: "Пойдём к тебе", next: "gate" },
          { text: "Пока", next: "bye", by: { m1: { next: "door" } } },
        ],
      },
      gate: { goto: [{ meter: "i", min: 50, next: "door" }, { next: "bye" }] },
      bye: { end: { kind: "friend", stars: 2, title: "Друзья", text: "Пока" } },
      door: {
        stage: "У неё дома",
        say: [{ text: "Заходи", img: "n" }],
        choices: [{ text: "Секрет", next: "best", if: "knows" }, { text: "Обычный", next: "best" }],
      },
      best: { end: { kind: "perfect", stars: 5, title: "Идеально", text: "откровенный текст", hint: "подсказка" } },
    },
  },
  images: { a: "media/img/a.webp", n: "media/img/n.webp" },
  variants: { a: ["media/img/a.webp", "media/img/a.alt1.webp"], n: ["media/img/n.webp"] },
  videos: { n: { src: "media/video/n.mp4", once: false } },
  audio: {
    music: { park: "media/audio/music/park.mp3" },
    voice: { Привет: "media/audio/voice_ru/1.mp3", Заходи: "media/audio/voice_ru/2.mp3" },
  },
};

const url = (p: string) => `/m/${p}`;

describe("freeReach", () => {
  it("обход через развилки и подмены по настроению, обрыв на платной главе", () => {
    const { reach, cut } = freeReach(play.quest, manifest);
    expect([...reach].sort()).toEqual(["bye", "gate", "meet", "mood"]);
    expect([...cut]).toEqual(["door"]);
  });
});

describe("buildPlay", () => {
  it("с Premium — всё, пути полные, описания кадров не уходят наружу", () => {
    const out = buildPlay(play, manifest, { full: true, lang: "ru", url });
    expect(Object.keys(out.quest.nodes)).toHaveLength(6);
    expect(out.images.n).toBe("/m/media/img/n.webp");
    expect(out.videos.n.src).toBe("/m/media/video/n.mp4");
    expect(out.quest.shots.n).toEqual({ positive: "bedroom", rating: "NSFW" });
    expect(JSON.stringify(out)).not.toContain("nude");
  });

  it("без Premium — урезанная копия с заглушкой и без платного медиа", () => {
    const free = freeMediaPaths([play], manifest);
    const out = buildPlay(play, manifest, { full: false, lang: "ru", url, freePaths: free });
    const nodes = out.quest.nodes;
    expect(nodes.gate.goto?.[0].next).toBe(PAYWALL_NODE);
    expect(nodes.meet.choices?.[1].by?.m1.next).toBe(PAYWALL_NODE);
    expect(nodes[PAYWALL_NODE].end?.kind).toBe(PAYWALL_KIND);
    // платная сцена — только счётчик секретов, без текста и картинок
    expect(nodes.door).toEqual({ choices: [{ text: "#0", if: "knows", next: PAYWALL_NODE }] });
    // платный финал — для коллекции, без текста
    expect(nodes.best).toEqual({ end: { kind: "perfect", stars: 5, title: "Идеально", hint: "подсказка" } });
    expect(out.images).toEqual({ a: "/m/media/img/a.webp" });
    expect(out.variants).toEqual({ a: ["/m/media/img/a.webp", "/m/media/img/a.alt1.webp"] });
    expect(out.videos).toEqual({});
    expect(out.audio.voice).toEqual({ Привет: "/m/media/audio/voice_ru/1.mp3" });
    expect(out.audio.music.park).toBe("/m/media/audio/music/park.mp3");
    const json = JSON.stringify(out);
    expect(json).not.toContain("n.webp");
    expect(json).not.toContain("откровенный текст");
    expect(json).not.toContain("Заходи");
  });

  it("слово атмосферы даёт тот же результат, что moodOf() по полному описанию", () => {
    expect(moodWord("Living room sofa, evening")).toBe("living room");
    expect(moodWord("bedroom at sunset")).toBe("sunset");
    expect(moodWord("city park")).toBe("day");
  });
});

describe("mediaToken", () => {
  it("подпись проверяется, чужая версия и истёкший срок — нет", () => {
    process.env.GAMES_MEDIA_SECRET = "test";
    const t = mediaToken("g", "v1");
    expect(checkMediaToken("g", "v1", t)).toBe(true);
    expect(checkMediaToken("g", "v2", t)).toBe(false);
    expect(checkMediaToken("g", "v1", t, Date.now() + 2 * 86400_000)).toBe(false);
    expect(checkMediaToken("g", "v1", "123.abc")).toBe(false);
    expect(checkMediaToken("g", "v1", undefined)).toBe(false);
  });
});

const DIR = join(__dirname, "../../../../.games-package/games/svidanie-v-parke");
(existsSync(join(DIR, "game.json")) ? describe : describe.skip)("«Свидание в парке»: без оплаты нет откровенного", () => {
  const m = JSON.parse(readFileSync(join(DIR, "game.json"), "utf-8")) as GameManifest;
  const plays = ["ru", "en"].map((l) => JSON.parse(readFileSync(join(DIR, `play.${l}.json`), "utf-8")) as PlayData);
  const free = freeMediaPaths(plays, m);

  it("в бесплатном нет ни одного nsfw-кадра и ролика", () => {
    for (const p of m.nsfw_images) expect(free.has(p)).toBe(false);
    expect([...free].some((p) => p.includes("/video/"))).toBe(false);
  });

  it.each(["ru", "en"])("урезанная копия %s: финалы и кадры для коллекции на месте, медиа только бесплатное", (lang) => {
    const play = plays.find((p) => p.lang === lang) as PlayData;
    const out = buildPlay(play, m, { full: false, lang, url: (p) => p, freePaths: free });
    const ends = new Set(Object.values(out.quest.nodes).filter((n) => n.end && n.end.kind !== PAYWALL_KIND).map((n) => n.end?.kind));
    expect(ends.size).toBe(m.stats.endings);
    expect(Object.keys(out.quest.shots)).toHaveLength(Object.keys(play.quest.shots).length);
    const media = [
      ...Object.values(out.images),
      ...Object.values(out.variants).flat(),
      ...Object.values(out.videos).map((v) => v.src),
      ...Object.values(out.audio).flatMap((x) => Object.values(x)),
    ];
    for (const p of media) expect(free.has(p)).toBe(true);
    // все переходы урезанной копии ведут в существующие сцены
    for (const [id, n] of Object.entries(out.quest.nodes)) {
      for (const next of [...(n.choices || []).map((c) => c.next), ...(n.goto || []).map((g) => g.next), n.next]) {
        if (next) expect([id, next, Boolean(out.quest.nodes[next])]).toEqual([id, next, true]);
      }
    }
  });
});
