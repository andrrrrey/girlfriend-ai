/**
 * @file voiceSample.ts
 * @description Образец голоса для кнопки ▶ в Шаге 2 создания персонажа: выбор
 * языка образца по языку и национальности персонажа и единый плеер (одновременно
 * звучит только один образец).
 */

import type { Lang } from "../../lib/i18n";

/** Язык общения персонажа (значение дропдауна «Язык») → язык образца. */
const LANGUAGE_TO_SAMPLE: Record<string, Lang> = {
  English: "en",
  Russian: "ru",
  German: "de",
  French: "fr",
};

/** Национальность → язык образца, если язык общения не из языков образцов. */
const NATIONALITY_TO_SAMPLE: Record<string, Lang> = {
  German: "de",
  French: "fr",
  Russian: "ru",
  Ukrainian: "ru",
};

/**
 * Язык образца: сначала язык общения персонажа, затем его национальность,
 * иначе английский.
 */
export function sampleLangFor(language?: string, nationality?: string): Lang {
  return (
    (language && LANGUAGE_TO_SAMPLE[language]) ||
    (nationality && NATIONALITY_TO_SAMPLE[nationality]) ||
    "en"
  );
}

/** URL образца на нужном языке; если его нет — английский, затем любой. */
export function pickSampleUrl(samples: Partial<Record<Lang, string>> | undefined, lang: Lang): string | null {
  if (!samples) return null;
  return samples[lang] || samples.en || Object.values(samples).find(Boolean) || null;
}

type PlayerState = "idle" | "loading" | "playing";

let audio: HTMLAudioElement | null = null;
let currentUrl: string | null = null;
let listener: ((url: string | null, state: PlayerState) => void) | null = null;

function emit(state: PlayerState) {
  listener?.(currentUrl, state);
}

/** Подписка на состояние плеера (одна, на страницу создания). */
export function onSampleState(fn: ((url: string | null, state: PlayerState) => void) | null) {
  listener = fn;
}

/** Останавливает текущий образец. */
export function stopSample() {
  if (audio) {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }
  currentUrl = null;
  emit("idle");
}

/** ▶ по образцу: тот же образец, что играет, — стоп; другой — играет вместо текущего. */
export function toggleSample(url: string) {
  if (currentUrl === url) {
    stopSample();
    return;
  }
  if (!audio) {
    audio = new Audio();
    audio.preload = "auto";
    audio.addEventListener("playing", () => emit("playing"));
    audio.addEventListener("ended", () => { currentUrl = null; emit("idle"); });
    audio.addEventListener("error", () => { if (currentUrl) { currentUrl = null; emit("idle"); } });
  }
  audio.pause();
  currentUrl = url;
  audio.src = url;
  emit("loading");
  audio.play().catch(() => {
    // Автоплей заблокирован или файл недоступен — возвращаем кнопку в исходное состояние.
    if (currentUrl === url) { currentUrl = null; emit("idle"); }
  });
}
