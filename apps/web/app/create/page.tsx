"use client";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../../context/auth";
import {
  characters, chats, createImageJob, getJobStatus, getCharacterOptions, getImageStyles, ApiError,
  getVoices, type Voice,
  type CharacterOption,
  getAppearanceOptions, getPoseOptions, getSceneOptions, getCameraOptions,
  type AppearanceOptionsResponse, type PoseOptionsResponse, type SceneOptionsResponse, type CameraOptionsResponse,
} from "../../lib/api";
import PremiumPopup, { premiumPopupFromError, type PremiumLimitType } from "../components/PremiumPopup";
import { useGeneration } from "../../context/generation";
import { useT } from "../../context/language";
import { useContentMode } from "../../context/contentMode";
import { localizeOption, optionLabel, toEnglishTag } from "../../lib/optionLabel";
import { optionThumb } from "../../lib/optionImage";
import { stylePreview } from "../../lib/stylePreview";
import { firstClause, isUnsafeForSoloAvatar, promptDescribesExpression, promptDescribesSetting } from "../../lib/peopleCount";
import { stylePromptPrefix } from "../../lib/prompt";
import { usePrefetchAllOptions } from "../../lib/use-prefetch-all-options";
import type { Lang, TKey } from "../../lib/i18n";
import { PAGE_CSS } from "./styles";
import { onSampleState, pickSampleUrl, sampleLangFor, stopSample, toggleSample } from "./voiceSample";
import {
  ORIENTATIONS, NATIONALITIES, LANGUAGES, ETHNICITIES, VOICES,
  EYE_COLORS, HAIR_STYLES, HAIR_COLORS, BODY_TYPES, BREAST_SIZES, BUTT_SIZES,
  RELATIONSHIP_TYPES, FAMILY_STATUSES, LIFESTYLES, WORKS, HOBBIES,
  KINKS_1, KINKS_2, KINKS_3, STYLES, PERSONALITIES, STAGE_ICONS, AGE_MIN, AGE_MAX,
  CHEVRON_SVG, GENERATE_BTN_SVG, VOICE_ICON_SVG, CHECK_SVG, LOADER_SVG,
} from "./data";
import { svgIcon, PERSONALITY_ICONS, LIFESTYLE_ICONS } from "./icons";

/* ── Module-level state for AI image generation ── */

let previewImageUrl: string | null = null;
// Точный промпт и seed, которыми сгенерирован ПОКАЗАННЫЙ сейчас аватар.
// Присваиваются строго вместе с previewImageUrl (в обработчиках завершения
// джоба), чтобы после перегенераций промпт/seed всегда соответствовали картинке.
let previewImagePrompt: string | null = null;
let previewImageSeed: number | null = null;
// Чекпоинт (Civitai AIR) показанного аватара — из meta.model готового джоба.
// Переиспользуется при генерации картинок персонажа, чтобы модель (а значит
// стиль/внешность) совпадала. Без этого Civitai берёт СЛУЧАЙНЫЙ чекпоинт из пула
// стиля каждый раз, и картинки в чате не похожи на аватар.
let previewImageModel: string | null = null;
// Промпт/seed текущего запущенного джоба — фиксируются в момент старта и
// «применяются» к preview* только когда именно этот джоб успешно завершится.
// avatarPrompt здесь — ТОЛЬКО внешность (identity), без случайной позы/сцены/кадра:
// иначе при добавлении новой позы в чате получаются противоречивые позы (голова
// на ногах, два силуэта).
let pendingAvatarPrompt: string | null = null;
let pendingAvatarSeed: number | null = null;
let previewPollInterval: ReturnType<typeof setInterval> | null = null;
let avatarGenerated = false;
let lastAvatarJobId: string | null = null;

let generationContextStartFn: ((jobId: string, type: "image" | "video", prompt: string, model: string, source?: string) => void) | null = null;
/** Мост к попапу лимитов/кредитов компонента (генерация аватара — вне React). */
let premiumPopupFn: ((p: { limitType: PremiumLimitType; limit: number; used: number }) => void) | null = null;

// Текущий режим контента (nsfw|sfw) из контекста — мост к module-scope функциям
// генерации аватара. В SFW аватар генерируется как безопасный контент.
let activeContentMode: "nsfw" | "sfw" = "nsfw";

let cachedAppearanceOptions: AppearanceOptionsResponse | null = null;
let cachedPoseOptions: PoseOptionsResponse | null = null;
let cachedSceneOptions: SceneOptionsResponse | null = null;
let cachedCameraOptions: CameraOptionsResponse | null = null;

// Включённые в админке модели изображений (как на странице генерации). Аватар
// персонажа генерируем через активную модель — её провайдер задаёт маршрут.
type ImageModel = { id: string; name: string; description: string; provider?: string };
let enabledImageModels: ImageModel[] = [];


/* ── HTML Builders ────────────────────────────── */

// Module-level translator, set from the component before content is built so the
// many string-template builders below can localize without threading `t` through.
let tr: (key: TKey, vars?: Record<string, string | number>) => string = (k) => k;
// Текущий язык — для отображаемых подписей значений шага «Характер». Сами
// значения (data-value / data-selected) остаются английскими: они уходят в
// промпты/профиль, поэтому переводим только то, что видит пользователь.
let currentLang: Lang = "en";

const REL_RU: Record<string, string> = {
  "Girlfriend": "Девушка", "Boyfriend": "Парень", "Friend": "Друг", "Companion": "Спутник",
  "Mentor": "Наставник", "Rival": "Соперник", "Secret Lover": "Тайный любовник",
  "Soulmate": "Родственная душа", "Sugar Baby": "Содержанка", "Mistress": "Любовница",
  "Dominatrix": "Госпожа", "Submissive Partner": "Покорный партнёр",
};
const FAM_RU: Record<string, string> = {
  "Single": "Свободна", "In a Relationship": "В отношениях", "Married": "Замужем",
  "Divorced": "В разводе", "Widowed": "Вдова", "Separated": "В расставании", "Complicated": "Всё сложно",
};
const PERS_NAME_RU: Record<string, string> = {
  "Overly Confident": "Чрезмерно уверенная", "Mysterious": "Таинственная",
  "Obsessed With You": "Одержима тобой", "Caregiver": "Заботливая", "Dominant": "Доминантная",
  "Submissive": "Покорная", "Seductress": "Соблазнительница", "Cruel & Unforgiving": "Жестокая и беспощадная",
  "Free Spirited": "Свободолюбивая", "Demanding Bully": "Требовательная задира",
  "Hopeless Romantic": "Безнадёжный романтик", "Insatiable": "Ненасытная",
  "Shy & Innocent": "Скромная и невинная", "Playful Tease": "Игривая кокетка",
  "Intellectual": "Интеллектуалка", "Motherly": "Материнская", "Tsundere": "Цундэрэ", "Yandere": "Яндэрэ",
};
const PERS_DESC_RU: Record<string, string> = {
  "Overly Confident": "Смелая и доминирующая, с магнетическим присутствием в близости.",
  "Mysterious": "Скрытная и интригующая, пробуждает любопытство в других.",
  "Obsessed With You": "Собственническая и нуждающаяся, с сильной зацикленностью на любви.",
  "Caregiver": "Нежная и опекающая, дарит успокаивающую чувственность.",
  "Dominant": "Напористая и властная, возбуждающая в эротических сценах.",
  "Submissive": "Уступчивая и послушная, находит удовольствие в подчинении.",
  "Seductress": "Соблазнительно скрытная, разжигает любопытство и желание.",
  "Cruel & Unforgiving": "Сурова и безжалостна, дарит мрачно-захватывающий опыт.",
  "Free Spirited": "Раскрепощённая и авантюрная, страстно спонтанная.",
  "Demanding Bully": "Агрессивная, использует силу, чтобы добиться своего.",
  "Hopeless Romantic": "Глубоко страстная, ценит эмоциональную близость.",
  "Insatiable": "Бесконечная страсть, постоянно требует твоей любви.",
  "Shy & Innocent": "Робкая и милая, легко смущается, с нежным обаянием.",
  "Playful Tease": "Остроумная и кокетливая — всё легко и весело.",
  "Intellectual": "Вдумчивая и красноречивая, любит глубокие беседы.",
  "Motherly": "Тёплая и оберегающая, дарит уют и поддержку.",
  "Tsundere": "Холодная снаружи, но глубоко заботливая внутри.",
  "Yandere": "Одержимо преданная, с сильной собственнической любовью.",
};

/** Отображаемая подпись значения дропдауна (RU при ru, иначе само значение). */
function cvLabel(field: string, value: string): string {
  if (currentLang !== "ru") return value;
  if (field === "relationshipType") return REL_RU[value] ?? value;
  if (field === "familyStatus") return FAM_RU[value] ?? value;
  return localizeOption(value, currentLang);
}

// HEX-карты для цветовых плашек (Цвет глаз / Цвет волос) — как в генерации изображения.
const EYE_COLOR_HEX: Record<string, string> = {
  Blue: "#4A90D9", Brown: "#8B4513", Green: "#228B22", Hazel: "#A8784E",
  Gray: "#808080", Amber: "#FFBF00", Violet: "#8B008B", Black: "#1a1a1a",
};
const HAIR_COLOR_HEX: Record<string, string> = {
  Blonde: "#F5DEB3", Brunette: "#5A3A22", Black: "#1a1a1a", Red: "#DC143C",
  Auburn: "#922724", Platinum: "#E5E4E2", Silver: "#C0C0C0", Pink: "#FF69B4",
  Blue: "#4169E1", Purple: "#8B008B", Ombre: "linear-gradient(135deg, #1a1a1a 40%, #F5DEB3 100%)",
  "Strawberry Blonde": "#D9A066", Copper: "#B87333", Caramel: "#AF6E4D",
};
const persName = (name: string) => (currentLang === "ru" ? PERS_NAME_RU[name] ?? name : name);
const persDesc = (name: string, desc: string) => (currentLang === "ru" ? PERS_DESC_RU[name] ?? desc : desc);

// Translation keys for the 9 stage titles (parallel to STAGE_NAMES).
const STAGE_TITLE_KEYS: TKey[] = [
  "create.stageBasic", "create.stageOrigin", "create.stageFacial", "create.stageBodyType",
  "create.stagePersonality", "create.stageLifestyle", "create.stageKinks", "create.stageMemories",
  "create.stageFinalPreview",
];

const pad = (n: number) => String(n).padStart(2, "0");

const AGE_SPAN = AGE_MAX - AGE_MIN;
const clampAge = (v: number) => Math.max(AGE_MIN, Math.min(AGE_MAX, Math.round(v)));
/** Подпись возраста: на верхней границе — «55+». */
const ageLabel = (v: number) => (v >= AGE_MAX ? `${AGE_MAX}+` : String(v));

// Смешанная внешность убрана из визарда — фильтруем и опции из админки.
const isMixedEthnicity = (name: string) => /^(mixed|смешанн(ая|ый|ое))$/i.test(name.trim());

/** Иконка в розовом кружке — единый стиль вместо эмодзи. */
const iconBadge = (name: string, size = 16) => `<span class="ic-badge">${svgIcon(name, size)}</span>`;

function dropdown(field: string, label: string, options: string[], def: string) {
  const opts = options.map((o) => `<div class="dropdown-option" data-value="${o}">${cvLabel(field, o)}</div>`).join("");
  return `<div class="dropdown-container" data-field="${field}" data-selected="${def}">
    <div class="dropdown-btn"><div class="text"><span class="lbl">${label}:</span><span class="val">${cvLabel(field, def)}</span></div>${CHEVRON_SVG}</div>
    <div class="dropdown-menu">${opts}</div></div>`;
}

function cardGrid(field: string, items: string[], scrollable = false, containerId?: string) {
  const cards = items.map((v) => `<div class="ethnicity-card" data-value="${v}"><span class="card-name">${cvLabel(field, v)}</span></div>`).join("");
  const idAttr = containerId ? ` id="${containerId}"` : "";
  return `<div class="ethnicity-grid${scrollable ? " facial-grid" : ""}" data-field="${field}"${idAttr}>${cards}</div>`;
}

// Сетка карточек с иконкой (образ жизни).
function iconCardGrid(field: string, items: string[], icons: Record<string, string>) {
  const cards = items
    .map((v) => `<div class="ethnicity-card icon-card" data-value="${v}">${iconBadge(icons[v] || "sparkle", 18)}<span class="card-name">${cvLabel(field, v)}</span></div>`)
    .join("");
  return `<div class="ethnicity-grid icon-grid" data-field="${field}">${cards}</div>`;
}

/**
 * Поле «свой вариант»: для чипов (мультивыбор) добавляет выбранный чип, для
 * карточек (одиночный выбор) — карточку и выбирает её. Значение уходит в
 * collectFormData как обычный выбор.
 */
function customInput(field: string, kind: "chip" | "card", placeholderKey: TKey) {
  return `<div class="custom-input-row" data-custom-for="${field}" data-kind="${kind}">
    <span class="custom-input-icon">${svgIcon("pen", 14)}</span>
    <input type="text" class="custom-input" maxlength="40" placeholder="${tr(placeholderKey)}">
    <button type="button" class="custom-add-btn">${svgIcon("plus", 14)}<span>${tr("create.customAdd")}</span></button>
  </div>`;
}

const sameValue = (a: string | undefined, b: string) => (a || "").trim().toLowerCase() === b.trim().toLowerCase();

/** Добавляет (или выбирает существующий) чип с произвольным значением. */
function addCustomChip(field: string, value: string) {
  const wrap = document.querySelector<HTMLElement>(`.tags-wrap[data-field="${field}"]`);
  if (!wrap || !value.trim()) return;
  const existing = Array.from(wrap.querySelectorAll<HTMLElement>(".tag-chip")).find((c) => sameValue(c.dataset.value, value));
  if (existing) { existing.classList.add("selected"); return; }
  const chip = document.createElement("div");
  chip.className = "tag-chip custom selected";
  chip.dataset.value = value.trim();
  chip.textContent = value.trim();
  chip.onclick = () => { chip.classList.toggle("selected"); wrap.classList.remove("field-error-ring"); };
  wrap.appendChild(chip);
  wrap.classList.remove("field-error-ring");
}

/** Добавляет (или выбирает существующую) карточку с произвольным значением. */
function addCustomCard(field: string, value: string) {
  const grid = document.querySelector<HTMLElement>(`.ethnicity-grid[data-field="${field}"]`);
  if (!grid || !value.trim()) return;
  grid.querySelectorAll(".ethnicity-card").forEach((c) => c.classList.remove("selected"));
  let card = Array.from(grid.querySelectorAll<HTMLElement>(".ethnicity-card")).find((c) => sameValue(c.dataset.value, value));
  if (!card) {
    card = document.createElement("div");
    card.className = "ethnicity-card icon-card custom-card";
    card.dataset.value = value.trim();
    card.innerHTML = iconBadge("sparkle", 18);
    const name = document.createElement("span");
    name.className = "card-name";
    name.textContent = value.trim();
    card.appendChild(name);
    const c = card;
    c.onclick = () => {
      grid.querySelectorAll(".ethnicity-card").forEach((x) => x.classList.remove("selected"));
      c.classList.add("selected");
      grid.classList.remove("field-error-ring");
    };
    grid.appendChild(card);
  }
  card.classList.add("selected");
  grid.classList.remove("field-error-ring");
}

// Сетка цветовых плашек с цветным кружком (data-value остаётся английским).
function colorCardGrid(field: string, items: string[], colorMap: Record<string, string>) {
  const cards = items
    .map((v) => {
      const c = colorMap[v] || "#888";
      return `<div class="ethnicity-card color-card" data-value="${v}"><span class="color-dot" style="background:${c}"></span><span class="card-name">${cvLabel(field, v)}</span></div>`;
    })
    .join("");
  return `<div class="ethnicity-grid color-grid" data-field="${field}">${cards}</div>`;
}

function imageCardGrid(field: string, containerId: string, scrollable = false) {
  return `<div class="ethnicity-grid${scrollable ? " facial-grid" : ""}" data-field="${field}" id="${containerId}"></div>`;
}

/** generationStyle выбранной карточки стиля (например, "realism"). */
function selectedGenerationStyle(): string | null {
  return document.querySelector<HTMLElement>("#style-row-container .style-card.selected")?.dataset?.generationStyle || null;
}

/**
 * Подменяет картинки карточек вариантов под выбранный стиль: у вариантов из пака
 * есть фото-превью для реализма (data-variants); без него — основная картинка.
 * Выбор в сетках не трогает — меняется только src.
 */
function applyImageStyle() {
  const style = selectedGenerationStyle();
  document.querySelectorAll<HTMLImageElement>("img.ethnicity-card-img[data-default-src]").forEach((img) => {
    let variants: Record<string, string> = {};
    try { variants = JSON.parse(img.dataset.variants || "{}"); } catch { /* пусто */ }
    const src = (style && variants[style]) || img.dataset.defaultSrc || "";
    if (img.getAttribute("src") !== src) img.setAttribute("src", src);
  });
}

function populateImageCards(containerId: string, options: CharacterOption[]) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const style = selectedGenerationStyle();
  container.innerHTML = options.map((o) => {
    const defaultSrc = optionThumb(o);
    const variants: Record<string, string> = {};
    for (const key of Object.keys(o.imageVariantUrls || {})) {
      const url = optionThumb(o, key);
      if (url && url !== defaultSrc) variants[key] = url;
    }
    const src = (style && variants[style]) || defaultSrc;
    const imgHtml = src
      ? `<img src="${src}" data-default-src="${defaultSrc || ""}" data-variants="${JSON.stringify(variants).replace(/"/g, "&quot;")}" alt="${o.name}" class="ethnicity-card-img" loading="lazy" decoding="async" />`
      : "";
    return `<div class="ethnicity-card" data-value="${o.name}" data-prompt="${(o.prompt || "").replace(/"/g, "&quot;")}">${imgHtml}<span class="card-name">${optionLabel(o, currentLang)}</span></div>`;
  }).join("");
  container.querySelectorAll<HTMLElement>(".ethnicity-card").forEach((card) => {
    card.onclick = () => {
      container.querySelectorAll(".ethnicity-card").forEach((c) => c.classList.remove("selected"));
      card.classList.add("selected");
      container.classList.remove("field-error-ring");
    };
  });
}

const escHtml = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const PLAY_SVG = '<svg class="voice-play-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5 3.5v9l7.5-4.5z"/></svg>';
const PAUSE_SVG = '<svg class="voice-play-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4" y="3.5" width="3" height="9" rx="0.8"/><rect x="9" y="3.5" width="3" height="9" rx="0.8"/></svg>';

// Голоса каталога (с образцами) — для кнопки ▶ и смены языка образца.
let catalogVoices: Voice[] = [];
// Голос из восстановленного черновика: каталог приходит позже восстановления.
let wantedVoice: string | null = null;

/** Язык образца для текущих значений «Язык» и «Национальность» Шага 2. */
function currentSampleLang(): Lang {
  const sel = (f: string) => document.querySelector<HTMLElement>(`.dropdown-container[data-field="${f}"]`)?.dataset?.selected;
  return sampleLangFor(sel("language"), sel("nationality"));
}

/** Проставляет кнопкам ▶ URL образца на языке персонажа (после смены языка/страны). */
function refreshVoiceSamples() {
  const lang = currentSampleLang();
  document.querySelectorAll<HTMLElement>("#voice-row-container .voice-play").forEach((btn) => {
    const voice = catalogVoices.find((v) => v.id === btn.dataset.id);
    const url = pickSampleUrl(voice?.samples, lang);
    if (btn.dataset.url !== (url ?? "")) {
      if (btn.classList.contains("playing") || btn.classList.contains("loading")) stopSample();
      btn.dataset.url = url ?? "";
    }
    btn.dataset.lang = lang;
  });
}

/** Отражает состояние плеера на кнопках ▶. */
function renderSampleState(url: string | null, state: "idle" | "loading" | "playing") {
  document.querySelectorAll<HTMLElement>("#voice-row-container .voice-play").forEach((btn) => {
    const active = state !== "idle" && !!url && btn.dataset.url === url;
    btn.classList.toggle("loading", active && state === "loading");
    btn.classList.toggle("playing", active && state === "playing");
    btn.innerHTML = active && state === "playing" ? PAUSE_SVG : PLAY_SVG;
    const label = tr(active ? "create.voiceStop" : "create.voicePlay");
    btn.setAttribute("aria-label", label);
    btn.title = label;
  });
}

// Перестраивает блок Voice (Шаг 2) голосами из каталога админки. Каждая кнопка
// несёт имя (для отображения/превью) и data-voice-id — реальный ElevenLabs voice
// id, который уйдёт в Character.voiceId и будет использован при озвучке в чате.
// У голоса с образцами есть кнопка ▶: образец на языке персонажа.
function populateVoiceCards(voices: Voice[]) {
  const container = document.getElementById("voice-row-container");
  if (!container || voices.length === 0) return;
  stopSample();
  catalogVoices = voices;
  const keep = wantedVoice ?? container.querySelector<HTMLElement>(".voice-btn.selected")?.dataset.value ?? null;
  const selectedIdx = Math.max(0, voices.findIndex((v) => v.name === keep));
  container.classList.add("voice-grid");
  container.innerHTML = voices
    .map((v, i) => {
      const name = escHtml(v.name);
      const desc = v.description?.[currentLang] || v.description?.en || "";
      const hasSamples = Object.values(v.samples ?? {}).some(Boolean);
      const play = hasSamples
        ? `<button type="button" class="voice-play" data-id="${escHtml(v.id)}" aria-label="${escHtml(tr("create.voicePlay"))}" title="${escHtml(tr("create.voicePlay"))}">${PLAY_SVG}</button>`
        : "";
      return `<div class="voice-btn voice-card${i === selectedIdx ? " selected" : ""}" data-value="${name}" data-voice-id="${escHtml(v.voiceId)}">${play}<div class="voice-text"><span class="voice-name">${name}</span>${desc ? `<span class="voice-desc">${escHtml(desc)}</span>` : ""}</div></div>`;
    })
    .join("");
  container.querySelectorAll<HTMLElement>(".voice-btn").forEach((btn) => {
    btn.onclick = () => {
      container.querySelectorAll(".voice-btn").forEach((b) => b.classList.remove("selected"));
      btn.classList.add("selected");
      wantedVoice = null;
    };
  });
  container.querySelectorAll<HTMLElement>(".voice-play").forEach((btn) => {
    btn.onclick = (e) => {
      // ▶ только слушает образец и не меняет выбранный голос.
      e.stopPropagation();
      if (btn.dataset.url) toggleSample(btn.dataset.url);
    };
  });
  refreshVoiceSamples();
  renderSampleState(null, "idle");
}

function chips(field: string, items: string[]) {
  return `<div class="tags-wrap" data-field="${field}">${items.map((v) => `<div class="tag-chip" data-value="${v}">${cvLabel(field, v)}</div>`).join("")}</div>`;
}

function stageHeader(num: number, titleKey: TKey, genDisabled = false) {
  return `<div class="form-header"><div class="stage-info"><div class="stage-label">${tr("create.stage")} ${pad(num)}</div>
    <div class="stage-title">${tr(titleKey)}</div></div>
    <div class="header-actions">
      <div class="btn-reset">${tr("create.reset")}</div>
      <div class="btn-generate${genDisabled ? " disabled" : ""}">${GENERATE_BTN_SVG}<span>${tr("gen.generateRandom")}</span></div>
    </div></div><div class="form-sep"></div>`;
}

// prev = null — первый шаг: кнопки «Назад» нет.
function navButtons(prev: number | null, next: number | "submit") {
  const right = next === "submit"
    ? `<div class="btn-bring-to-life disabled" id="btn-submit">${tr("create.bringToLife")}</div>`
    : `<div class="btn-continue" data-goto="${next}">${tr("create.continue")}</div>`;
  const back = prev === null ? "" : `<div class="btn-cancel" data-goto="${prev}">${tr("common.back")}</div>`;
  // Персонаж пользователя публикуется в общей галерее (isPublic по умолчанию) —
  // предупреждение перед публикацией (Internal Review, Part V, п. 13).
  const publishNotice = next === "submit"
    ? `<p class="publish-notice">Publishing this character to the public gallery: other users may see and interact with publicly shared content. Deleting your account does not automatically remove published material. You may request removal in accordance with applicable rights. See the <a href="/legal/acceptable-use" target="_blank">Acceptable Use Policy</a> and <a href="/legal/community-guidelines" target="_blank">Community Guidelines</a>.</p>`
    : "";
  return `${publishNotice}<div class="buttons-row">${back}${right}</div>`;
}

/* ── Stage HTML ───────────────────────────────── */

function stage01() {
  return `<div class="stage-content active" id="stage-01-content">
    ${stageHeader(1, "create.stageBasic")}
    <div class="dropdown-row">${dropdown("orientation", tr("create.orientation"), ORIENTATIONS, "Heterosexual")}</div>
    <div class="field"><div class="field-label">${tr("create.name")}</div><input type="text" class="input-text" id="input-name" placeholder="${tr("create.namePlaceholder")}" value=""></div>
    <div class="field"><div class="field-label">${tr("create.surname")}</div><input type="text" class="input-text" id="input-surname" placeholder="${tr("create.surnamePlaceholder")}"></div>
    <div class="field-age"><div class="field-label">${tr("create.age")}</div>
      <div class="slider-container"><span class="slider-min">${AGE_MIN}</span>
        <div class="slider-track" data-value="25"><div class="slider-fill"><div class="slider-thumb"><div class="slider-tooltip">25</div></div></div></div>
        <span class="slider-max">${AGE_MAX}+</span></div></div>
    <div class="field-style"><div class="field-label">${tr("create.style")}</div>
      <div class="style-row" id="style-row-container">${STYLES.map((s, i) => `<div class="style-card ${i === 0 ? "selected" : "unselected"}" data-value="${s}" data-generation-style=""><span class="name">${cvLabel("style", s)}</span></div>`).join("")}</div></div>
    ${navButtons(null, 2)}
  </div>`;
}

function stage02() {
  return `<div class="stage-content" id="stage-02-content">
    ${stageHeader(2, "create.stageOrigin")}
    <div class="dropdown-row">${dropdown("nationality", tr("create.nationality"), NATIONALITIES, "American")}${dropdown("language", tr("create.language"), LANGUAGES, "English")}</div>
    <div class="facial-scroll">
      <div class="ethnicity-section"><div class="field-label">${tr("create.ethnicity")}</div>${imageCardGrid("ethnicity", "ethnicity-grid-container")}</div>
      <div class="ethnicity-section" id="fantasy-race-section" style="display:none"><div class="field-label">${tr("create.fantasyRace")} <span style="color:#969696;font-weight:400">${tr("create.optional")}</span></div>${imageCardGrid("fantasyRace", "fantasy-race-grid-container")}</div>
      <div class="voice-section"><div class="field-label">${tr("create.voice")}</div>
        <div class="voice-row" id="voice-row-container">${VOICES.map((v, i) => `<div class="voice-btn${i === 0 ? " selected" : ""}" data-value="${v}">${VOICE_ICON_SVG}<span>${cvLabel("voice", v)}</span></div>`).join("")}</div></div>
    </div>
    ${navButtons(1, 3)}
  </div>`;
}

function stage03() {
  return `<div class="stage-content" id="stage-03-content">
    ${stageHeader(3, "create.stageFacial")}
    <div class="facial-scroll">
      <div class="ethnicity-section"><div class="field-label">${tr("create.hairColor")}</div>${colorCardGrid("hairColor", HAIR_COLORS, HAIR_COLOR_HEX)}</div>
      <div class="ethnicity-section"><div class="field-label">${tr("create.eyeColor")}</div>${colorCardGrid("eyeColor", EYE_COLORS, EYE_COLOR_HEX)}</div>
      <div class="ethnicity-section"><div class="field-label">${tr("create.hairStyle")}</div>${imageCardGrid("hairStyle", "hairstyle-grid-container", true)}</div>
    </div>
    ${navButtons(2, 4)}
  </div>`;
}

function stage04() {
  return `<div class="stage-content" id="stage-04-content">
    ${stageHeader(4, "create.stageBodyType")}
    <div class="facial-scroll">
      <div class="ethnicity-section"><div class="field-label">${tr("create.bodyType")}</div>${imageCardGrid("bodyType", "bodytype-grid-container", true)}</div>
      <div class="ethnicity-section"><div class="field-label">${tr("create.breastSize")}</div>${cardGrid("breastSize", BREAST_SIZES, true, "breast-grid-container")}</div>
      <div class="ethnicity-section"><div class="field-label">${tr("create.buttSize")}</div>${cardGrid("buttSize", BUTT_SIZES, true, "butt-grid-container")}</div>
    </div>
    ${navButtons(3, 5)}
  </div>`;
}

function stage05() {
  const persCards = PERSONALITIES.map((p) =>
    `<div class="personality-card" data-value="${p.name}"><div class="p-icon">${svgIcon(PERSONALITY_ICONS[p.name] || "sparkle", 14)}</div><div class="p-title">${persName(p.name)}</div><div class="p-desc">${persDesc(p.name, p.desc)}</div></div>`
  ).join("");
  return `<div class="stage-content" id="stage-05-content">
    ${stageHeader(5, "create.stagePersonality")}
    <div class="dropdown-row">${dropdown("relationshipType", tr("create.relationshipType"), RELATIONSHIP_TYPES, "Girlfriend")}${dropdown("familyStatus", tr("create.familyStatus"), FAMILY_STATUSES, "Single")}</div>
    <div class="personality-scroll"><div class="field-label">${tr("create.personality")}</div><div class="personality-grid">${persCards}</div></div>
    ${navButtons(4, 6)}
  </div>`;
}

function stage06() {
  return `<div class="stage-content" id="stage-06-content">
    ${stageHeader(6, "create.stageLifestyle")}
    <div class="facial-scroll">
      <div class="ethnicity-section"><div class="field-label">${tr("create.lifestyle")}</div>${iconCardGrid("lifestyle", LIFESTYLES, LIFESTYLE_ICONS)}${customInput("lifestyle", "card", "create.customLifestylePh")}</div>
      <div class="tags-section"><div class="field-label">${tr("create.work")}</div>${chips("work", WORKS)}${customInput("work", "chip", "create.customWorkPh")}</div>
      <div class="tags-section"><div class="field-label">${tr("create.hobby")}</div>${chips("hobbies", HOBBIES)}${customInput("hobbies", "chip", "create.customHobbyPh")}</div>
    </div>
    ${navButtons(5, 7)}
  </div>`;
}

function stage07() {
  return `<div class="stage-content" id="stage-07-content">
    ${stageHeader(7, "create.stageKinks")}
    <div class="facial-scroll">
      <div class="tags-section"><div class="field-label">${tr("create.kinksScenarios")}</div>${chips("kinks1", KINKS_1)}${customInput("kinks1", "chip", "create.customKinkPh")}</div>
      <div class="tags-section"><div class="field-label">${tr("create.kinksPower")}</div>${chips("kinks2", KINKS_2)}${customInput("kinks2", "chip", "create.customKinkPh")}</div>
      <div class="tags-section"><div class="field-label">${tr("create.kinksSensory")}</div>${chips("kinks3", KINKS_3)}${customInput("kinks3", "chip", "create.customKinkPh")}</div>
    </div>
    ${navButtons(6, 8)}
  </div>`;
}

function stage08() {
  return `<div class="stage-content" id="stage-08-content">
    ${stageHeader(8, "create.stageMemories", true)}
    <div class="facial-scroll">
      <div class="memory-field"><div class="memory-label">${tr("create.childhoodMemory")}</div>
        <textarea class="memory-textarea" id="memory-childhood" placeholder="${tr("create.childhoodPlaceholder")}"></textarea></div>
      <div class="memory-field"><div class="memory-label">${tr("create.lifeStory")}</div>
        <textarea class="memory-textarea" id="memory-lifestory" placeholder="${tr("create.lifeStoryPlaceholder")}"></textarea></div>
      <div class="memory-field"><div class="memory-label">${tr("create.phobias")}</div>
        <textarea class="memory-textarea" id="memory-phobias" placeholder="${tr("create.phobiasPlaceholder")}"></textarea></div>
    </div>
    ${navButtons(7, 9)}
  </div>`;
}

function stage09() {
  return `<div class="stage-content" id="stage-09-content">
    <div class="s9-header">
      <div class="stage-info"><div class="stage-label">${tr("create.stage")} 09</div><div class="stage-title">${tr("create.stageFinalPreview")}</div></div>
    </div>
    <div class="s9-sep"></div>
    <div class="s9-body">
      <!-- LEFT: avatar card -->
      <div class="s9-avatar-col">
        <div class="s9-avatar-wrap">
          <img id="s9-avatar-img" class="s9-avatar-img" src="" style="display:none">
          <div id="s9-avatar-spinner" class="s9-spinner-wrap">
            <div class="s9-spinner" id="s9-avatar-spin"></div>
            <div class="s9-spinner-txt" id="s9-avatar-status">${tr("create.generating")}</div>
            <div class="s9-spinner-hint" id="s9-avatar-hint" style="display:none"></div>
          </div>
          <button class="s9-regen-btn" id="s9-regen-btn" title="${tr("create.regenerate")}">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 102.13-9.36L1 10"/></svg>
          </button>
        </div>
        <div class="s9-name-row">
          <span id="preview-name" class="s9-name">${tr("create.character")}</span>
        </div>
        <div class="s9-age-row">
          <span id="preview-age" class="s9-age">25 yo</span>
        </div>
      </div>
      <!-- RIGHT: tabs + attribute grid -->
      <div class="s9-attrs-col">
        <div class="preview-tabs">
          <div class="preview-tab active" data-tab="tab-appearance">${tr("create.tabAppearance")}</div>
          <div class="preview-tab" data-tab="tab-personality">${tr("create.tabPersonality")}</div>
          <div class="preview-tab" data-tab="tab-memories">${tr("create.tabMemories")}</div>
        </div>
        <div class="s9-tab-sep"></div>
        <div class="preview-tab-content active" id="tab-appearance"></div>
        <div class="preview-tab-content" id="tab-personality"></div>
        <div class="preview-tab-content" id="tab-memories"></div>
      </div>
    </div>
    ${navButtons(8, "submit")}
  </div>`;
}

/* ── Stages Progress Panel ────────────────────── */

// Активный шаг: иконка + орбита с «шариком», летающим вокруг (см. .stage-orbit в styles.ts).
function activeStageIconInner(i: number) {
  const svg = STAGE_ICONS[i].replace(/__CLR__/g, "white");
  return `<span class="stage-halo"></span><span class="stage-orbit"><span class="stage-orbit-ring"></span><span class="stage-orbit-ball"></span></span>`
    + `<div class="icon-content"><svg width="16" height="16" viewBox="0 0 16 16" fill="none">${svg}</svg></div>`;
}

function stagesPanel() {
  let html = '<div class="stages-panel">';
  for (let i = 1; i <= 9; i++) {
    const svgInner = STAGE_ICONS[i].replace(/__CLR__/g, i === 1 ? "white" : "#969696");
    const isActive = i === 1;
    const iconClass = isActive ? "stage-icon-active" : "stage-icon-inactive";
    const iconContent = isActive
      ? activeStageIconInner(i)
      : `<svg width="16" height="16" viewBox="0 0 16 16" fill="none">${svgInner}</svg>`;
    const desc = isActive
      ? `<div class="stage-desc" id="stage-${pad(i)}-desc">${tr("create.facialDesc")}</div>`
      : "";
    const textClass = isActive ? "stage-text with-desc" : "stage-text";
    html += `<div class="progress-stage" id="stage-${pad(i)}-progress">
      <div class="${iconClass}" id="stage-${pad(i)}-icon">${iconContent}</div>
      <div class="${textClass}" id="stage-${pad(i)}-text">
        <div class="header"><div class="stage-number">${tr("create.stage")} ${pad(i)}</div>
        <div class="stage-name" id="stage-${pad(i)}-name">${tr(STAGE_TITLE_KEYS[i - 1])}</div></div>${desc}
      </div>${isActive ? "" : LOADER_SVG.replace('class="loader-icon"', `class="loader-icon" id="stage-${pad(i)}-loader"`)}
    </div>`;
    if (i < 9) {
      const sepClass = i === 1 ? "pink" : "gray";
      html += `<div class="stage-separator" id="sep-${pad(i)}-${pad(i + 1)}"><div class="stage-sep-line ${sepClass}"></div></div>`;
    }
  }
  html += "</div>";
  return html;
}

/* ── Full page content ────────────────────────── */

function mobileDots() {
  const dots = Array.from({ length: 9 }, (_, i) => {
    const n = i + 1;
    return `<div class="mobile-dot${n === 1 ? " active" : ""}" id="mdot-${pad(n)}"></div>${n < 9 ? '<div class="mobile-dot-line"></div>' : ""}`;
  }).join("");
  return `<div class="mobile-progress-dots">${dots}</div>`;
}

function buildContent() {
  return `<div class="create-header">
      <div class="breadcrumb">${tr("create.breadcrumb")}</div>
      <div class="page-title"><span class="pink">${tr("create.titlePink")}</span>${tr("create.titleRest")}</div>
    </div>
    ${mobileDots()}
    <div class="create-body">
      ${stagesPanel()}
      <div class="form-card">${stage01()}${stage02()}${stage03()}${stage04()}${stage05()}${stage06()}${stage07()}${stage08()}${stage09()}</div>
    </div>`;
}

/* ── Collect form data from DOM ───────────────── */

/** Свободные уточнения внешности с шага 9 (вкладка перерисовывается — значения держим здесь). */
const customDetails = { appearance: "", face: "" };
const CUSTOM_DETAILS_MAX = 500;

function collectFormData() {
  const sel = (f: string) => document.querySelector<HTMLElement>(`[data-field="${f}"]`)?.dataset?.selected;
  const card = (f: string) => document.querySelector<HTMLElement>(`.ethnicity-grid[data-field="${f}"] .ethnicity-card.selected`)?.dataset?.value;
  const cardPrompt = (f: string) => document.querySelector<HTMLElement>(`.ethnicity-grid[data-field="${f}"] .ethnicity-card.selected`)?.dataset?.prompt || undefined;
  const chipVals = (f: string) => Array.from(document.querySelectorAll<HTMLElement>(`.tags-wrap[data-field="${f}"] .tag-chip.selected`)).map((c) => c.dataset.value!);
  const pers = () => document.querySelector<HTMLElement>(".personality-card.selected")?.dataset?.value;
  // data-value — английское имя (у фолбэка) или имя голоса каталога; подпись может быть переведена.
  const voice = () => document.querySelector<HTMLElement>(".voice-btn.selected")?.dataset?.value;
  // Реальный ElevenLabs voice id есть только у голосов из каталога админки.
  // У захардкоженного фолбэка его нет → voiceId undefined → голос по умолчанию.
  const voiceId = () => document.querySelector<HTMLElement>(".voice-btn.selected")?.dataset?.voiceId || undefined;
  const style = () => document.querySelector<HTMLElement>(".style-card.selected")?.dataset?.value;
  const genStyle = () => document.querySelector<HTMLElement>(".style-card.selected")?.dataset?.generationStyle;

  return {
    name: (document.getElementById("input-name") as HTMLInputElement)?.value || "Character",
    surname: (document.getElementById("input-surname") as HTMLInputElement)?.value || undefined,
    age: parseInt(document.querySelector<HTMLElement>(".slider-track")?.dataset?.value || "25"),
    gender: "Female",
    orientation: sel("orientation") || "Heterosexual",
    style: style() || "Realistic",
    generationStyle: genStyle() || "",
    nationality: sel("nationality"),
    language: sel("language"),
    ethnicity: card("ethnicity"),
    ethnicityPrompt: cardPrompt("ethnicity"),
    fantasyRace: card("fantasyRace"),
    fantasyRacePrompt: cardPrompt("fantasyRace"),
    voice: voice(),
    voiceId: voiceId(),
    eyeColor: card("eyeColor"),
    hairStyle: card("hairStyle"),
    hairStylePrompt: cardPrompt("hairStyle"),
    hairColor: card("hairColor"),
    bodyType: card("bodyType"),
    bodyTypePrompt: cardPrompt("bodyType"),
    breastSize: card("breastSize"),
    buttSize: card("buttSize"),
    personality: pers(),
    relationshipType: sel("relationshipType"),
    familyStatus: sel("familyStatus"),
    lifestyle: card("lifestyle"),
    work: chipVals("work"),
    hobbies: chipVals("hobbies"),
    kinks: [...chipVals("kinks1"), ...chipVals("kinks2"), ...chipVals("kinks3")],
    childhoodMemory: (document.getElementById("memory-childhood") as HTMLTextAreaElement)?.value || undefined,
    lifeStory: (document.getElementById("memory-lifestory") as HTMLTextAreaElement)?.value || undefined,
    phobias: (document.getElementById("memory-phobias") as HTMLTextAreaElement)?.value || undefined,
    customAppearance: customDetails.appearance.trim() || undefined,
    customFace: customDetails.face.trim() || undefined,
  };
}

/* ── Form state persistence ─────────────────── */

const DRAFT_LS_KEY = "create_character_draft";

interface CreateDraft {
  currentStage: number;
  formData: ReturnType<typeof collectFormData>;
  previewImageUrl: string | null;
  previewImagePrompt: string | null;
  previewImageSeed: number | null;
  previewImageModel: string | null;
  // pending — промпт/seed джоба, который мог быть в процессе на момент reload;
  // применяются к preview* когда джоб завершится (в pollForAvatarResult).
  pendingAvatarPrompt: string | null;
  pendingAvatarSeed: number | null;
  avatarGenerated: boolean;
  lastAvatarJobId: string | null;
}

function saveFormState(stageNum: number) {
  try {
    const data = collectFormData();
    const draft: CreateDraft = {
      currentStage: stageNum,
      formData: data,
      previewImageUrl,
      previewImagePrompt,
      previewImageSeed,
      previewImageModel,
      pendingAvatarPrompt,
      pendingAvatarSeed,
      avatarGenerated,
      lastAvatarJobId,
    };
    localStorage.setItem(DRAFT_LS_KEY, JSON.stringify(draft));
  } catch { /* ignore */ }
}

function restoreFormState(): boolean {
  try {
    const raw = localStorage.getItem(DRAFT_LS_KEY);
    if (!raw) return false;
    const draft: CreateDraft = JSON.parse(raw);
    if (!draft || !draft.formData) return false;
    const d = draft.formData;

    // Restore inputs
    const nameInput = document.getElementById("input-name") as HTMLInputElement | null;
    if (nameInput && d.name) nameInput.value = d.name;
    const surnameInput = document.getElementById("input-surname") as HTMLInputElement | null;
    if (surnameInput && d.surname) surnameInput.value = d.surname;

    // Restore age slider
    if (d.age) {
      const track = document.querySelector<HTMLElement>(".slider-track");
      const fill = document.querySelector<HTMLElement>(".slider-fill");
      const tooltip = document.querySelector<HTMLElement>(".slider-tooltip");
      if (track && fill && tooltip) {
        const age = clampAge(d.age);
        fill.style.width = ((age - AGE_MIN) / AGE_SPAN) * 100 + "%";
        tooltip.textContent = ageLabel(age);
        track.dataset.value = String(age);
      }
    }

    // Restore dropdowns
    const restoreDropdown = (field: string, value: string | undefined | null) => {
      if (!value) return;
      const container = document.querySelector<HTMLElement>(`.dropdown-container[data-field="${field}"]`);
      if (!container) return;
      container.dataset.selected = value;
      const valEl = container.querySelector<HTMLElement>(".val");
      if (valEl) valEl.textContent = cvLabel(field, value);
    };
    // Не восстанавливаем гендер, отключённый админом — остаётся дефолтный Female.
    restoreDropdown("orientation", d.orientation);
    restoreDropdown("nationality", d.nationality);
    restoreDropdown("language", d.language);
    refreshVoiceSamples();
    restoreDropdown("relationshipType", d.relationshipType);
    restoreDropdown("familyStatus", d.familyStatus);

    // Restore style selection
    if (d.style) {
      const styleRow = document.getElementById("style-row-container");
      if (styleRow) {
        styleRow.querySelectorAll<HTMLElement>(".style-card").forEach((c) => {
          c.classList.remove("selected", "unselected");
          c.classList.add(c.dataset.value === d.style ? "selected" : "unselected");
        });
        applyImageStyle();
      }
    }

    // Restore card selections (ethnicity, eyeColor, hairStyle, hairColor, bodyType, breastSize, buttSize, lifestyle)
    const restoreCard = (field: string, value: string | undefined | null) => {
      if (!value) return;
      const grid = document.querySelector<HTMLElement>(`.ethnicity-grid[data-field="${field}"]`);
      if (!grid) return;
      grid.querySelectorAll(".ethnicity-card").forEach((c) => c.classList.remove("selected"));
      const card = Array.from(grid.querySelectorAll<HTMLElement>(".ethnicity-card")).find((c) => c.dataset.value === value);
      if (card) card.classList.add("selected");
      // Свой вариант (поле «custom») — карточки нет в списке, создаём заново.
      else if (grid.parentElement?.querySelector(`.custom-input-row[data-custom-for="${field}"]`)) addCustomCard(field, value);
    };
    restoreCard("ethnicity", d.ethnicity);
    restoreCard("fantasyRace", d.fantasyRace);
    restoreCard("eyeColor", d.eyeColor);
    restoreCard("hairStyle", d.hairStyle);
    restoreCard("hairColor", d.hairColor);
    restoreCard("bodyType", d.bodyType);
    restoreCard("breastSize", d.breastSize);
    restoreCard("buttSize", d.buttSize);
    restoreCard("lifestyle", d.lifestyle);

    // Restore voice
    if (d.voice) {
      const btns = Array.from(document.querySelectorAll<HTMLElement>(".voice-btn"));
      const match = btns.find((b) => b.dataset.value === d.voice || b.querySelector(".voice-name, span")?.textContent?.trim() === d.voice);
      if (match) {
        btns.forEach((b) => b.classList.toggle("selected", b === match));
        wantedVoice = match.dataset.value ?? null;
      } else {
        // Каталог ещё не загрузился — выберем этот голос, когда он придёт.
        wantedVoice = d.voice;
      }
    }

    // Restore personality
    if (d.personality) {
      document.querySelectorAll<HTMLElement>(".personality-card").forEach((c) => {
        c.classList.toggle("selected", c.dataset.value === d.personality);
      });
    }

    // Restore chips (work, hobbies, kinks)
    // Возвращает значения, для которых чипа в поле не нашлось (свои варианты).
    const restoreChips = (field: string, values: string[] | undefined): string[] => {
      if (!values || values.length === 0) return [];
      const wrap = document.querySelector<HTMLElement>(`.tags-wrap[data-field="${field}"]`);
      if (!wrap) return [];
      const found = new Set<string>();
      wrap.querySelectorAll<HTMLElement>(".tag-chip").forEach((chip) => {
        const on = values.includes(chip.dataset.value || "");
        chip.classList.toggle("selected", on);
        if (on) found.add(chip.dataset.value || "");
      });
      return values.filter((v) => !found.has(v));
    };
    restoreChips("work", d.work).forEach((v) => addCustomChip("work", v));
    restoreChips("hobbies", d.hobbies).forEach((v) => addCustomChip("hobbies", v));
    // Kinks are stored as combined array — need to restore across all 3 fields;
    // не найденные ни в одной группе — свои варианты, кладём в первую.
    if (d.kinks && d.kinks.length > 0) {
      const m1 = restoreChips("kinks1", d.kinks);
      const m2 = restoreChips("kinks2", d.kinks);
      const m3 = restoreChips("kinks3", d.kinks);
      d.kinks.filter((v) => m1.includes(v) && m2.includes(v) && m3.includes(v)).forEach((v) => addCustomChip("kinks1", v));
    }

    // Restore textareas
    const memChildhood = document.getElementById("memory-childhood") as HTMLTextAreaElement | null;
    if (memChildhood && d.childhoodMemory) memChildhood.value = d.childhoodMemory;
    const memLifestory = document.getElementById("memory-lifestory") as HTMLTextAreaElement | null;
    if (memLifestory && d.lifeStory) memLifestory.value = d.lifeStory;
    const memPhobias = document.getElementById("memory-phobias") as HTMLTextAreaElement | null;
    if (memPhobias && d.phobias) memPhobias.value = d.phobias;

    customDetails.appearance = d.customAppearance ?? "";
    customDetails.face = d.customFace ?? "";

    // Restore module-level state
    if (draft.previewImageUrl) previewImageUrl = draft.previewImageUrl;
    if (draft.previewImagePrompt) previewImagePrompt = draft.previewImagePrompt;
    if (typeof draft.previewImageSeed === "number") previewImageSeed = draft.previewImageSeed;
    if (draft.previewImageModel) previewImageModel = draft.previewImageModel;
    if (draft.pendingAvatarPrompt) pendingAvatarPrompt = draft.pendingAvatarPrompt;
    if (typeof draft.pendingAvatarSeed === "number") pendingAvatarSeed = draft.pendingAvatarSeed;
    if (draft.avatarGenerated) avatarGenerated = draft.avatarGenerated;
    if (draft.lastAvatarJobId) lastAvatarJobId = draft.lastAvatarJobId;

    // If we have a jobId but no image yet, poll for the result
    if (draft.lastAvatarJobId && !draft.previewImageUrl && draft.currentStage === 9) {
      avatarGenerated = true;
      pollForAvatarResult(draft.lastAvatarJobId);
    }

    // Navigate to saved stage
    if (draft.currentStage > 1) {
      goToStage(draft.currentStage);
    }

    return true;
  } catch {
    return false;
  }
}

/* ── Stage validation ────────────────────────── */

function validateStage(n: number): { valid: boolean; errors: { field: string; message: string }[] } {
  const errors: { field: string; message: string }[] = [];

  const hasCard = (field: string) =>
    !!document.querySelector(`.ethnicity-grid[data-field="${field}"] .ethnicity-card.selected`);
  const hasChip = (field: string) =>
    document.querySelectorAll(`.tags-wrap[data-field="${field}"] .tag-chip.selected`).length > 0;

  switch (n) {
    case 1: {
      const name = (document.getElementById("input-name") as HTMLInputElement)?.value?.trim();
      if (!name) errors.push({ field: "input-name", message: tr("create.errName") });
      break;
    }
    case 2:
      // Этничность ИЛИ фэнтези-раса (фэнтези-раса опциональна и заменяет этничность).
      if (!hasCard("ethnicity") && !hasCard("fantasyRace")) errors.push({ field: "ethnicity", message: tr("create.errEthnicity") });
      break;
    case 3:
      if (!hasCard("eyeColor")) errors.push({ field: "eyeColor", message: tr("create.errEyeColor") });
      if (!hasCard("hairStyle")) errors.push({ field: "hairStyle", message: tr("create.errHairStyle") });
      if (!hasCard("hairColor")) errors.push({ field: "hairColor", message: tr("create.errHairColor") });
      break;
    case 4:
      if (!hasCard("bodyType")) errors.push({ field: "bodyType", message: tr("create.errBodyType") });
      if (!hasCard("breastSize")) errors.push({ field: "breastSize", message: tr("create.errBreastSize") });
      if (!hasCard("buttSize")) errors.push({ field: "buttSize", message: tr("create.errButtSize") });
      break;
    case 5:
      if (!document.querySelector(".personality-card.selected"))
        errors.push({ field: "personality", message: tr("create.errPersonality") });
      break;
    case 6:
      if (!hasCard("lifestyle")) errors.push({ field: "lifestyle", message: tr("create.errLifestyle") });
      if (!hasChip("work")) errors.push({ field: "work", message: tr("create.errWork") });
      if (!hasChip("hobbies")) errors.push({ field: "hobbies", message: tr("create.errHobby") });
      break;
    case 7:
      if (!hasChip("kinks1") && !hasChip("kinks2") && !hasChip("kinks3"))
        errors.push({ field: "kinks1", message: tr("create.errKink") });
      break;
  }

  return { valid: errors.length === 0, errors };
}

function showValidationErrors(stageNum: number, errors: { field: string; message: string }[]) {
  clearValidationErrors(stageNum);
  const stageEl = document.getElementById(`stage-${pad(stageNum)}-content`);
  if (!stageEl) return;

  for (const err of errors) {
    if (err.field === "input-name") {
      document.getElementById("input-name")?.classList.add("field-error-ring");
    } else if (err.field === "personality") {
      stageEl.querySelector(".personality-grid")?.classList.add("field-error-ring");
    } else {
      stageEl.querySelector(`[data-field="${err.field}"]`)?.classList.add("field-error-ring");
    }
  }

  const buttonsRow = stageEl.querySelector(".buttons-row");
  if (buttonsRow) {
    const errorDiv = document.createElement("div");
    errorDiv.className = "create-error stage-validation-error";
    errorDiv.textContent = errors.length === 1
      ? errors[0].message
      : tr("create.errFillHighlighted", { count: errors.length });
    buttonsRow.parentElement?.insertBefore(errorDiv, buttonsRow);
  }

  const continueBtn = stageEl.querySelector<HTMLElement>(".btn-continue");
  if (continueBtn) {
    continueBtn.classList.add("shake");
    setTimeout(() => continueBtn.classList.remove("shake"), 400);
  }
}

function clearValidationErrors(stageNum: number) {
  const stageEl = document.getElementById(`stage-${pad(stageNum)}-content`);
  if (!stageEl) return;
  stageEl.querySelectorAll(".field-error-ring").forEach((el) => el.classList.remove("field-error-ring"));
  stageEl.querySelectorAll(".stage-validation-error").forEach((el) => el.remove());
}

/* ── Randomize stage fields ──────────────────── */

const RANDOM_NAMES = ["Aria", "Luna", "Mia", "Zara", "Nina", "Lexi", "Ivy", "Jade", "Chloe", "Ruby", "Stella", "Nora", "Alex", "Max", "Kai", "Leo", "Finn", "Suki", "Hana", "Yuki"];

function randomizeStage(n: number) {
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
  const pickN = <T,>(arr: readonly T[], min: number, max: number): T[] => {
    const count = min + Math.floor(Math.random() * (max - min + 1));
    const shuffled = [...arr].sort(() => Math.random() - 0.5);
    return shuffled.slice(0, count);
  };

  const selectCard = (field: string, value: string) => {
    const grid = document.querySelector<HTMLElement>(`.ethnicity-grid[data-field="${field}"]`);
    if (!grid) return;
    grid.querySelectorAll(".ethnicity-card").forEach((c) => c.classList.remove("selected"));
    const card = grid.querySelector<HTMLElement>(`.ethnicity-card[data-value="${value}"]`);
    card?.classList.add("selected");
  };

  const selectRandomCard = (field: string) => {
    const grid = document.querySelector<HTMLElement>(`.ethnicity-grid[data-field="${field}"]`);
    if (!grid) return;
    const cards = Array.from(grid.querySelectorAll<HTMLElement>(".ethnicity-card"));
    if (cards.length === 0) return;
    const idx = Math.floor(Math.random() * cards.length);
    cards.forEach((c) => c.classList.remove("selected"));
    cards[idx].classList.add("selected");
  };

  const selectChips = (field: string, values: string[]) => {
    const wrap = document.querySelector<HTMLElement>(`.tags-wrap[data-field="${field}"]`);
    if (!wrap) return;
    wrap.querySelectorAll(".tag-chip").forEach((c) => c.classList.remove("selected"));
    for (const v of values) {
      wrap.querySelector<HTMLElement>(`.tag-chip[data-value="${v}"]`)?.classList.add("selected");
    }
  };

  const setDropdown = (field: string, value: string) => {
    const container = document.querySelector<HTMLElement>(`.dropdown-container[data-field="${field}"]`);
    if (!container) return;
    container.dataset.selected = value;
    const valEl = container.querySelector<HTMLElement>(".val");
    if (valEl) valEl.textContent = cvLabel(field, value);
  };

  switch (n) {
    case 1: {
      const nameInput = document.getElementById("input-name") as HTMLInputElement | null;
      if (nameInput) nameInput.value = pick(RANDOM_NAMES);
      nameInput?.classList.remove("field-error-ring");
      setSliderValue(AGE_MIN + Math.floor(Math.random() * (AGE_SPAN + 1)));
      setDropdown("orientation", pick(ORIENTATIONS));
      const styleRow = document.getElementById("style-row-container");
      if (styleRow) {
        const cards = styleRow.querySelectorAll<HTMLElement>(".style-card");
        const idx = Math.floor(Math.random() * cards.length);
        cards.forEach((c, i) => {
          c.classList.remove("selected", "unselected");
          c.classList.add(i === idx ? "selected" : "unselected");
        });
        applyImageStyle();
      }
      break;
    }
    case 2:
      selectRandomCard("ethnicity");
      setDropdown("nationality", pick(NATIONALITIES));
      setDropdown("language", pick(LANGUAGES));
      const voiceBtns = document.querySelectorAll<HTMLElement>(".voice-btn");
      if (voiceBtns.length) {
        const idx = Math.floor(Math.random() * voiceBtns.length);
        voiceBtns.forEach((b) => b.classList.remove("selected"));
        voiceBtns[idx].classList.add("selected");
        wantedVoice = null;
      }
      refreshVoiceSamples();
      break;
    case 3:
      selectCard("eyeColor", pick(EYE_COLORS));
      selectRandomCard("hairStyle");
      selectCard("hairColor", pick(HAIR_COLORS));
      break;
    case 4:
      selectRandomCard("bodyType");
      selectCard("breastSize", pick(BREAST_SIZES));
      selectCard("buttSize", pick(BUTT_SIZES));
      break;
    case 5: {
      const persGrid = document.querySelector<HTMLElement>(".personality-grid");
      if (persGrid) {
        const cards = persGrid.querySelectorAll<HTMLElement>(".personality-card");
        const idx = Math.floor(Math.random() * cards.length);
        cards.forEach((c) => c.classList.remove("selected"));
        cards[idx]?.classList.add("selected");
      }
      setDropdown("relationshipType", pick(RELATIONSHIP_TYPES));
      setDropdown("familyStatus", pick(FAMILY_STATUSES));
      break;
    }
    case 6:
      selectCard("lifestyle", pick(LIFESTYLES));
      selectChips("work", pickN(WORKS, 1, 3));
      selectChips("hobbies", pickN(HOBBIES, 1, 3));
      break;
    case 7:
      selectChips("kinks1", pickN(KINKS_1, 1, 3));
      selectChips("kinks2", pickN(KINKS_2, 1, 2));
      selectChips("kinks3", pickN(KINKS_3, 1, 2));
      break;
  }
}

/* ── Populate stage-09 preview ────────────────── */

function row(icon: string, label: string, value: string) {
  return `<div class="pers-row"><div class="pers-row-icon">${icon}</div><div class="pers-row-text"><span class="pers-row-label">${label}</span><span class="pers-row-value">${value || tr("create.notSet")}</span></div></div>`;
}

function colorNameToHex(name: string | undefined): string {
  if (!name) return "#555";
  const map: Record<string, string> = {
    black: "#1a1a1a", brown: "#6b3a2a", blonde: "#f5d67b", red: "#c0392b",
    auburn: "#8b2500", gray: "#888", white: "#eee", silver: "#ccc",
    blue: "#2980b9", green: "#27ae60", hazel: "#7d6608", amber: "#d4a017",
    violet: "#8e44ad", pink: "#e91e8c", purple: "#6c3483",
  };
  return map[name.toLowerCase()] ?? "#555";
}

function s9Tile(icon: string, name: string, label: string) {
  return `<div class="s9-tile"><div class="s9-tile-icon">${icon}</div><div class="s9-tile-name">${name || "—"}</div><div class="s9-tile-label">${label}</div></div>`;
}

function s9ColorTile(color: string | undefined, label: string) {
  const hex = colorNameToHex(color);
  const disp = color ? localizeOption(color, currentLang) : "—";
  return `<div class="s9-color-tile"><div class="s9-color-dot" style="background:${hex}"></div><div class="s9-color-info"><div class="s9-color-name">${disp}</div><div class="s9-tile-label">${label}</div></div></div>`;
}

function s9PersRow(icon: string, label: string, value: string) {
  return `<div class="s9-pers-row"><div class="s9-pers-icon">${icon}</div><div class="s9-pers-text"><div class="s9-pers-label">${label}</div><div class="s9-pers-value">${value || tr("create.notSet")}</div></div></div>`;
}

function populatePreview() {
  const d = collectFormData();
  const nameEl = document.getElementById("preview-name");
  const ageEl = document.getElementById("preview-age");
  if (nameEl) nameEl.textContent = d.surname ? `${d.name} ${d.surname}` : d.name;
  if (ageEl) ageEl.textContent = tr("create.yo", { age: ageLabel(d.age) });

  // Appearance tab — tile grid + color tiles + custom textareas
  const app = document.getElementById("tab-appearance");
  if (app) {
    app.innerHTML = `
      <div class="s9-attr-grid">
        ${s9Tile(iconBadge("volume"), d.voice ? localizeOption(d.voice, currentLang) : "—", tr("create.pvVoice"))}
        ${s9Tile(iconBadge("scissors"), d.hairStyle ? localizeOption(d.hairStyle, currentLang) : "—", tr("create.pvHairstyle"))}
        ${s9Tile(iconBadge("globe"), d.ethnicity ? localizeOption(d.ethnicity, currentLang) : "—", tr("create.pvEthnicity"))}
        <div class="s9-color-tiles">
          ${s9ColorTile(d.eyeColor, tr("create.pvEyes"))}
          ${s9ColorTile(d.hairColor, tr("create.pvHair"))}
        </div>
      </div>
      <div class="s9-attr-grid" style="grid-template-columns:repeat(3,1fr)">
        ${s9Tile(iconBadge("body"), d.bodyType ? localizeOption(d.bodyType, currentLang) : "—", tr("create.pvBodyType"))}
        ${s9Tile(iconBadge("sparkle"), d.breastSize ? localizeOption(d.breastSize, currentLang) : "—", tr("create.pvBreastSize"))}
        ${s9Tile(iconBadge("peach"), d.buttSize ? localizeOption(d.buttSize, currentLang) : "—", tr("create.pvButtSize"))}
      </div>
      <div class="s9-custom-textareas">
        <div>
          <div class="s9-custom-label">${tr("create.customAppearance")}</div>
          <textarea class="s9-custom-textarea" data-custom="appearance" maxlength="${CUSTOM_DETAILS_MAX}" placeholder="${tr("create.customAppearancePh")}">${escHtml(customDetails.appearance)}</textarea>
        </div>
        <div>
          <div class="s9-custom-label">${tr("create.customFace")}</div>
          <textarea class="s9-custom-textarea" data-custom="face" maxlength="${CUSTOM_DETAILS_MAX}" placeholder="${tr("create.customFacePh")}">${escHtml(customDetails.face)}</textarea>
        </div>
      </div>`;
    app.querySelectorAll<HTMLTextAreaElement>(".s9-custom-textarea").forEach((area) => {
      area.oninput = () => {
        customDetails[area.dataset.custom as keyof typeof customDetails] = area.value;
        saveFormState(9);
      };
    });
  }

  // Personality tab — text rows
  const per = document.getElementById("tab-personality");
  if (per) {
    per.innerHTML = `<div class="s9-pers-list">
      ${s9PersRow(iconBadge("message", 14), tr("create.pvPersonality"), d.personality ? persName(d.personality) : "")}
      ${s9PersRow(iconBadge("home", 14), tr("create.pvLifestyle"), d.lifestyle ? localizeOption(d.lifestyle, currentLang) : "")}
      ${s9PersRow(iconBadge("couple", 14), tr("create.pvRelationship"), d.relationshipType ? cvLabel("relationshipType", d.relationshipType) : "")}
      ${s9PersRow(iconBadge("family", 14), tr("create.pvFamilyStatus"), d.familyStatus ? cvLabel("familyStatus", d.familyStatus) : "")}
      ${s9PersRow(iconBadge("briefcase", 14), tr("create.pvWork"), d.work?.join(", ") || "")}
      ${s9PersRow(iconBadge("target", 14), tr("create.pvHobbies"), d.hobbies?.join(", ") || "")}
      ${s9PersRow(iconBadge("flame", 14), tr("create.pvKinks"), d.kinks?.join(", ") || "")}
    </div>`;
  }

  // Memories tab — text rows
  const mem = document.getElementById("tab-memories");
  if (mem) {
    mem.innerHTML = `<div class="s9-pers-list">
      ${s9PersRow(iconBadge("star", 14), tr("create.pvChildhood"), d.childhoodMemory || "")}
      ${s9PersRow(iconBadge("book", 14), tr("create.pvLifeStory"), d.lifeStory || "")}
      ${s9PersRow(iconBadge("ghost", 14), tr("create.pvPhobias"), d.phobias || "")}
    </div>`;
  }
}

/* ── AI Avatar generation ─────────────────────── */

async function loadGenerationOptions() {
  if (cachedAppearanceOptions) return;
  try {
    const [appearance, pose, scene, camera] = await Promise.all([
      getAppearanceOptions(),
      getPoseOptions(),
      getSceneOptions(),
      getCameraOptions(),
    ]);
    cachedAppearanceOptions = appearance;
    cachedPoseOptions = pose;
    cachedSceneOptions = scene;
    cachedCameraOptions = camera;
  } catch { /* ignore — will use basic prompt */ }
}

// Загружает список включённых в админке моделей изображений (для выбора провайдера аватара).
async function loadImageModels() {
  if (enabledImageModels.length) return;
  try {
    enabledImageModels = await getImageStyles();
  } catch { /* ignore — упадём на дефолтный провайдер */ }
}

function pickRandomPrompts(): string[] {
  const pick = <T,>(arr: T[]): T | undefined => arr.length ? arr[Math.floor(Math.random() * arr.length)] : undefined;
  // Аватар — один человек: во всех категориях отбрасываем опции на двоих+ и с
  // чужими руками/ногами/людьми в кадре (POV-руки зрителя, «гладят по голове»,
  // толпа на фоне…) — иначе модель дорисовывает лишние конечности и клонов.
  const solo = <T extends { prompt?: string | null },>(opts: T[]): T[] => opts.filter((o) => !isUnsafeForSoloAvatar(o.prompt));
  const prompts: string[] = [];
  let poseSetsScene = false;

  if (cachedAppearanceOptions) {
    const allOutfits = solo(cachedAppearanceOptions.OUTFITS.flatMap(c => c.options));
    const outfit = pick(allOutfits);
    if (outfit?.prompt) prompts.push(outfit.prompt);
  }

  if (cachedPoseOptions) {
    const poses = solo(cachedPoseOptions.POSE.flatMap(c => c.options));
    const pose = pick(poses);

    // Выражение — только если поза сама его не задаёт (иначе «poker face» +
    // «довольная улыбка» в одном промпте).
    if (!promptDescribesExpression(pose?.prompt)) {
      const expressions = solo(cachedPoseOptions.FACIAL_EXPRESSION.flatMap(c => c.options));
      const expr = pick(expressions);
      // Только первая фраза: полные описания (~250 символов) перетягивают генерацию.
      if (expr?.prompt) prompts.push(firstClause(expr.prompt));
    }
    if (pose?.prompt) prompts.push(pose.prompt);
    poseSetsScene = promptDescribesSetting(pose?.prompt);
  }

  // Локация — только если поза не задаёт свою обстановку (кровать, душ, кухня…),
  // иначе две сцены спорят и модель рисует коллаж из нескольких кадров.
  if (cachedSceneOptions && !poseSetsScene) {
    const locations = solo(cachedSceneOptions.LOCATION.flatMap(c => c.options));
    const loc = pick(locations);
    // Локация — фоном и одной фразой, иначе вместо персонажа рисуется одна обстановка.
    if (loc?.prompt) prompts.push(`background: ${firstClause(loc.prompt)}`);
  }

  if (cachedCameraOptions) {
    const framings = solo(cachedCameraOptions.FRAMING);
    const framing = pick(framings);
    if (framing?.prompt) prompts.push(framing.prompt);
  }

  return prompts;
}

function buildAvatarPrompt(d: ReturnType<typeof collectFormData>, extraPrompts: string[] = []): string {
  // Предпочитаем английский data-prompt опции; если его нет — берём name и
  // прогоняем через toEnglishTag, чтобы русские подписи из манифеста
  // (Орк, Дреды) не попали в промпт как есть.
  const parts = [
    stylePromptPrefix(d.style, d.generationStyle),
    toEnglishTag(d.gender) || "female",
    d.age ? `${d.age} years old` : "",
    // Модели тянут к молодым лицам — для 40+ явно называем зрелый возраст.
    d.age >= 40 ? "mature, visible signs of age" : "",
    d.fantasyRacePrompt || toEnglishTag(d.fantasyRace) || d.ethnicityPrompt || toEnglishTag(d.ethnicity),
    d.hairColor ? `${toEnglishTag(d.hairColor)} hair` : "",
    d.hairStylePrompt || (d.hairStyle ? `${toEnglishTag(d.hairStyle)} hairstyle` : ""),
    d.eyeColor ? `${toEnglishTag(d.eyeColor)} eyes` : "",
    d.bodyTypePrompt || (d.bodyType ? `${toEnglishTag(d.bodyType)} body` : ""),
    // Свои уточнения с шага 9 — учитываются при перегенерации аватара и дальше в чате.
    d.customFace, d.customAppearance,
    ...extraPrompts,
    "beautiful, high quality, detailed",
  ].filter(Boolean);
  return parts.join(", ");
}

/** Через сколько ожидания показываем «дольше обычного» и даём перезапустить. */
const AVATAR_SLOW_MS = 45_000;
/** Через сколько прекращаем ждать и предлагаем повторить. */
const AVATAR_GIVE_UP_MS = 5 * 60_000;

type AvatarUi =
  | { kind: "loading"; queued: boolean; elapsedSec: number }
  | { kind: "slow"; queued: boolean; elapsedSec: number }
  | { kind: "error"; message: string };

/**
 * Состояние карточки аватара на шаге 9. Элементы ищем заново каждый раз —
 * шаг может быть перерисован, пока идёт опрос.
 */
function setAvatarUi(ui: AvatarUi) {
  const wrap = document.getElementById("s9-avatar-spinner");
  const spin = document.getElementById("s9-avatar-spin");
  const status = document.getElementById("s9-avatar-status");
  const hint = document.getElementById("s9-avatar-hint");
  const regen = document.getElementById("s9-regen-btn");
  if (wrap) wrap.style.display = "flex";
  if (ui.kind === "error") {
    if (spin) spin.style.display = "none";
    if (status) status.textContent = ui.message;
    if (hint) { hint.textContent = tr("create.avatarRetryHint"); hint.style.display = ""; }
    regen?.removeAttribute("disabled");
    regen?.classList.add("attention");
    return;
  }
  if (spin) spin.style.display = "";
  const base = ui.queued ? tr("create.avatarQueued") : tr("create.generating");
  if (status) status.textContent = ui.elapsedSec >= 5 ? `${base} ${ui.elapsedSec}s` : base;
  if (ui.kind === "slow") {
    if (hint) { hint.textContent = tr("create.avatarSlow"); hint.style.display = ""; }
    // Долго — даём перезапустить, не дожидаясь (старый джоб просто бросаем).
    regen?.removeAttribute("disabled");
    regen?.classList.add("attention");
  } else {
    if (hint) hint.style.display = "none";
    regen?.classList.remove("attention");
  }
}

function stopAvatarPoll() {
  if (previewPollInterval) { clearInterval(previewPollInterval); previewPollInterval = null; }
}

/**
 * Опрос джоба аватара. identity-промпт/seed берутся из pending* (их выставляет
 * startAvatarGeneration до запуска джоба и они сохраняются в черновике).
 * Показывает время ожидания и статус очереди; через AVATAR_SLOW_MS — подсказку
 * и активную кнопку перегенерации, через AVATAR_GIVE_UP_MS — ошибку.
 */
function pollForAvatarResult(jobId: string) {
  stopAvatarPoll();
  let startedAt = Date.now();
  let createdAtApplied = false;
  let inFlight = false;

  const checkJob = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const status = await getJobStatus(jobId);
      // После перезагрузки страницы отсчёт — от создания джоба, а не от открытия.
      if (!createdAtApplied && status.createdAt) {
        const created = Date.parse(status.createdAt);
        if (Number.isFinite(created) && created < startedAt) startedAt = created;
        createdAtApplied = true;
      }
      if (lastAvatarJobId && lastAvatarJobId !== jobId) { stopAvatarPoll(); return; } // уже перезапущен
      if (status.status === "completed" && status.output?.url) {
        stopAvatarPoll();
        previewImageUrl = status.output.url;
        // identity-промпт/seed/чекпоинт показанного аватара = pending этого джоба.
        previewImagePrompt = pendingAvatarPrompt;
        previewImageSeed = pendingAvatarSeed;
        previewImageModel = status.output.meta?.model ?? previewImageModel;
        const img = document.getElementById("s9-avatar-img") as HTMLImageElement | null;
        const spinner = document.getElementById("s9-avatar-spinner");
        const regenBtn = document.getElementById("s9-regen-btn");
        const submitBtn = document.getElementById("btn-submit");
        if (img) { img.src = previewImageUrl!; img.style.display = "block"; }
        if (spinner) spinner.style.display = "none";
        if (regenBtn) { regenBtn.removeAttribute("disabled"); regenBtn.classList.remove("attention"); }
        if (submitBtn) submitBtn.classList.remove("disabled");
        saveFormState(9);
        return;
      }
      if (status.status === "failed") {
        stopAvatarPoll();
        avatarGenerated = false;
        setAvatarUi({ kind: "error", message: tr("create.avatarFailed") });
        return;
      }
      const elapsed = Date.now() - startedAt;
      if (elapsed >= AVATAR_GIVE_UP_MS) {
        stopAvatarPoll();
        avatarGenerated = false;
        setAvatarUi({ kind: "error", message: tr("create.avatarTimeout") });
        return;
      }
      const queued = status.status === "pending" || status.status === "queued";
      const elapsedSec = Math.floor(elapsed / 1000);
      setAvatarUi(elapsed >= AVATAR_SLOW_MS ? { kind: "slow", queued, elapsedSec } : { kind: "loading", queued, elapsedSec });
    } catch { /* сеть моргнула — попробуем на следующем тике */ } finally {
      inFlight = false;
    }
  };

  checkJob();
  previewPollInterval = setInterval(checkJob, 2000);
}

async function startAvatarGeneration() {
  avatarGenerated = true;
  const data = collectFormData();
  // Don't await — use cached options if available, load in background for next time
  loadGenerationOptions();
  loadImageModels();
  const extraPrompts = pickRandomPrompts();
  const prompt = buildAvatarPrompt(data, extraPrompts);
  // identity — только внешность, БЕЗ случайных позы/сцены/кадра (extraPrompts).
  // Именно её сохраняем как avatarPrompt и переиспользуем в чате/генерации, добавляя
  // нужную позу. Полный prompt (с extraPrompts) идёт только в текущую генерацию.
  const identityPrompt = buildAvatarPrompt(data, []);
  // Фиксируем seed этой генерации и запоминаем identity+seed как pending — они
  // «применятся» к preview* только при успешном завершении именно этого джоба,
  // поэтому при перегенерации не будет рассинхрона с показанной картинкой.
  const seed = Math.floor(Math.random() * 2_147_483_647);
  pendingAvatarPrompt = identityPrompt;
  pendingAvatarSeed = seed;

  const img = document.getElementById("s9-avatar-img") as HTMLImageElement | null;
  const regenBtn = document.getElementById("s9-regen-btn");
  const submitBtn = document.getElementById("btn-submit");
  if (img) { img.style.display = "none"; }
  setAvatarUi({ kind: "loading", queued: true, elapsedSec: 0 });
  if (regenBtn) { regenBtn.setAttribute("disabled", "true"); regenBtn.classList.remove("attention"); }
  if (submitBtn) { submitBtn.classList.add("disabled"); }

  if (previewPollInterval) { clearInterval(previewPollInterval); previewPollInterval = null; }

  try {
    // Маршрут по включённой в админке модели (как на странице генерации):
    // активная модель = первая включённая; её провайдер определяет бэкенд.
    await loadImageModels();
    const activeModel = enabledImageModels[0];
    // Аватар — вертикальный 9:16 (SDXL 768×1344 — родной бакет модели; дефолтный
    // 1024×1536 выше ~1 Мп и даёт вытянутую анатомию). hiresFix: аватар — исходник
    // для всех фото персонажа (чат, generation), поэтому дорабатываем его в большем
    // разрешении (апскейл + img2img-проход, Civitai SD/SDXL).
    const jobPayload: Parameters<typeof createImageJob>[0] = { prompt, seed, aspectRatio: "9:16", hiresFix: true, contentMode: activeContentMode };
    if (activeModel) {
      jobPayload.model = activeModel.id;
      jobPayload.provider = activeModel.provider;
      if (activeModel.provider === "civitai") {
        // generationStyle из выбранного стиля; иначе дефолт realism, чтобы Civitai
        // использовался даже для стилей без явного маппинга.
        jobPayload.generationStyle = data.generationStyle || "realism";
      }
    } else if (data.generationStyle) {
      // Фолбэк, если список моделей не загрузился: прежнее поведение.
      jobPayload.provider = "civitai";
      jobPayload.generationStyle = data.generationStyle;
    }
    let job: Awaited<ReturnType<typeof createImageJob>>;
    try {
      job = await createImageJob(jobPayload);
    } catch (err) {
      // Генерация не запущена (лимит, нет кредитов): снимаем спиннер, даём повторить.
      avatarGenerated = false;
      const popup = err instanceof ApiError ? premiumPopupFromError(err.body) : null;
      if (popup && premiumPopupFn) {
        const spinner = document.getElementById("s9-avatar-spinner");
        if (spinner) spinner.style.display = "none";
        document.getElementById("s9-regen-btn")?.removeAttribute("disabled");
        premiumPopupFn(popup);
      } else {
        // Иначе карточка оставалась пустой без объяснений.
        setAvatarUi({ kind: "error", message: tr("create.avatarFailed") });
      }
      return;
    }
    lastAvatarJobId = job.jobId;
    if (generationContextStartFn) {
      generationContextStartFn(job.jobId, "image", prompt, data.generationStyle || "default", "character-creation");
    }
    saveFormState(9);
    pollForAvatarResult(job.jobId);
  } catch {
    avatarGenerated = false;
    setAvatarUi({ kind: "error", message: tr("create.avatarFailed") });
  }
}

/* ── Stage navigation logic ───────────────────── */


function goToStage(n: number) {
  document.querySelectorAll(".stage-content").forEach((el) => el.classList.remove("active"));
  document.getElementById(`stage-${pad(n)}-content`)?.classList.add("active");

  for (let i = 1; i <= 9; i++) {
    const icon = document.getElementById(`stage-${pad(i)}-icon`);
    const textEl = document.getElementById(`stage-${pad(i)}-text`);
    const nameEl = document.getElementById(`stage-${pad(i)}-name`);
    const loader = document.getElementById(`stage-${pad(i)}-loader`);
    if (!icon) continue;
    // Пройденные шаги кликабельны в левом меню — возврат на них (как кнопка Back).
    const row = document.getElementById(`stage-${pad(i)}-progress`);
    if (row) {
      row.classList.toggle("is-done", i < n);
      if (i < n) {
        row.setAttribute("role", "button");
        row.setAttribute("tabindex", "0");
      } else {
        row.removeAttribute("role");
        row.removeAttribute("tabindex");
      }
    }

    if (i < n) {
      icon.className = "stage-icon-completed";
      icon.innerHTML = CHECK_SVG;
      if (nameEl) nameEl.style.textDecoration = "line-through";
      if (textEl) textEl.classList.remove("with-desc");
      const desc = document.getElementById(`stage-${pad(i)}-desc`);
      if (desc) desc.style.display = "none";
      if (loader) loader.style.display = "none";
    } else if (i === n) {
      // Перезапускаем анимацию появления при каждом переходе на шаг.
      icon.className = "stage-icon-active";
      void icon.offsetWidth;
      icon.classList.add("stage-enter");
      icon.innerHTML = activeStageIconInner(i);
      if (nameEl) nameEl.style.textDecoration = "none";
      if (textEl) textEl.classList.add("with-desc");
      let desc = document.getElementById(`stage-${pad(i)}-desc`);
      if (!desc) {
        desc = document.createElement("div");
        desc.className = "stage-desc";
        desc.id = `stage-${pad(i)}-desc`;
        desc.textContent = tr("create.facialDesc");
        textEl?.appendChild(desc);
      } else {
        desc.style.display = "";
      }
      if (loader) loader.style.display = "none";
    } else {
      icon.className = "stage-icon-inactive";
      const svg = STAGE_ICONS[i].replace(/__CLR__/g, "#969696");
      icon.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none">${svg}</svg>`;
      if (nameEl) nameEl.style.textDecoration = "none";
      if (textEl) textEl.classList.remove("with-desc");
      const desc = document.getElementById(`stage-${pad(i)}-desc`);
      if (desc) desc.style.display = "none";
      if (loader) loader.style.display = "";
    }
  }

  for (let i = 1; i < 9; i++) {
    const sep = document.getElementById(`sep-${pad(i)}-${pad(i + 1)}`);
    if (sep) sep.innerHTML = n > i ? '<div class="stage-sep-line pink"></div>' : '<div class="stage-sep-line gray"></div>';
  }

  // Update mobile dots
  for (let i = 1; i <= 9; i++) {
    const dot = document.getElementById(`mdot-${pad(i)}`);
    if (!dot) continue;
    dot.className = `mobile-dot${i === n ? " active" : i < n ? " done" : ""}`;
  }

  initInteractive();
  if (n === 9) {
    populatePreview();
    if (previewImageUrl) {
      const img = document.getElementById("s9-avatar-img") as HTMLImageElement | null;
      const spinner = document.getElementById("s9-avatar-spinner");
      const regenBtn = document.getElementById("s9-regen-btn");
      const submitBtn = document.getElementById("btn-submit");
      if (img) { img.src = previewImageUrl; img.style.display = "block"; }
      if (spinner) spinner.style.display = "none";
      if (regenBtn) regenBtn.removeAttribute("disabled");
      if (submitBtn) submitBtn.classList.remove("disabled");
    } else if (!avatarGenerated) {
      startAvatarGeneration();
    }
  }
  saveFormState(n);
}

/* ── Interactive handlers ─────────────────────── */

function initInteractive() {
  // Card grids — single select per grid
  document.querySelectorAll<HTMLElement>(".ethnicity-grid").forEach((grid) => {
    grid.querySelectorAll<HTMLElement>(".ethnicity-card").forEach((card) => {
      card.onclick = () => {
        grid.querySelectorAll(".ethnicity-card").forEach((c) => c.classList.remove("selected"));
        card.classList.add("selected");
        grid.classList.remove("field-error-ring");
      };
    });
  });

  // Style cards
  document.querySelectorAll<HTMLElement>(".style-row").forEach((row) => {
    row.querySelectorAll<HTMLElement>(".style-card").forEach((card) => {
      card.onclick = () => {
        row.querySelectorAll(".style-card").forEach((c) => { c.classList.remove("selected"); c.classList.add("unselected"); });
        card.classList.remove("unselected");
        card.classList.add("selected");
        applyImageStyle();
      };
    });
  });

  // Voice buttons
  document.querySelectorAll<HTMLElement>(".voice-btn").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll(".voice-btn").forEach((b) => b.classList.remove("selected"));
      btn.classList.add("selected");
    };
  });

  // Personality cards
  document.querySelectorAll<HTMLElement>(".personality-grid").forEach((grid) => {
    grid.querySelectorAll<HTMLElement>(".personality-card").forEach((card) => {
      card.onclick = () => {
        grid.querySelectorAll(".personality-card").forEach((c) => c.classList.remove("selected"));
        card.classList.add("selected");
        grid.classList.remove("field-error-ring");
      };
    });
  });

  // Tag chips — multi-select
  document.querySelectorAll<HTMLElement>(".tags-wrap").forEach((wrap) => {
    wrap.querySelectorAll<HTMLElement>(".tag-chip").forEach((chip) => {
      chip.onclick = () => {
        chip.classList.toggle("selected");
        wrap.classList.remove("field-error-ring");
      };
    });
  });

  // Поля «свой вариант»
  document.querySelectorAll<HTMLElement>(".custom-input-row").forEach((row) => {
    const field = row.dataset.customFor!;
    const input = row.querySelector<HTMLInputElement>(".custom-input");
    const btn = row.querySelector<HTMLElement>(".custom-add-btn");
    if (!input || !btn) return;
    const add = () => {
      const value = input.value.replace(/[<>"]/g, "").trim();
      if (!value) return;
      if (row.dataset.kind === "card") addCustomCard(field, value);
      else addCustomChip(field, value);
      input.value = "";
    };
    btn.onclick = add;
    input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } };
  });

  // Preview tab switching
  document.querySelectorAll<HTMLElement>(".preview-tab").forEach((tab) => {
    tab.onclick = () => {
      document.querySelectorAll(".preview-tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      document.querySelectorAll(".preview-tab-content").forEach((c) => c.classList.remove("active"));
      const id = tab.dataset.tab;
      if (id) document.getElementById(id)?.classList.add("active");
    };
  });

  // Regenerate avatar button (use onclick to avoid stacking handlers)
  const regenBtnEl = document.getElementById("s9-regen-btn");
  if (regenBtnEl) {
    regenBtnEl.onclick = (e) => {
      e.stopPropagation();
      startAvatarGeneration();
    };
  }
}

/* ── Age slider (DOM-query based, survives page rebuilds) ── */

// Состояние и хелперы слайдера держим на уровне модуля и читаем элементы из DOM
// в момент события — так глобальные слушатели регистрируются один раз и
// продолжают работать после перестроения разметки (смена языка).
let sliderDragging = false;

function setSliderValue(val: number) {
  const track = document.querySelector<HTMLElement>(".slider-track");
  const fill = document.querySelector<HTMLElement>(".slider-fill");
  const tooltip = document.querySelector<HTMLElement>(".slider-tooltip");
  if (!track || !fill || !tooltip) return;
  const v = clampAge(val);
  fill.style.width = ((v - AGE_MIN) / AGE_SPAN) * 100 + "%";
  tooltip.textContent = ageLabel(v);
  track.dataset.value = String(v);
}

function setSliderByClientX(clientX: number) {
  const track = document.querySelector<HTMLElement>(".slider-track");
  if (!track) return;
  const rect = track.getBoundingClientRect();
  setSliderValue(AGE_MIN + Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * AGE_SPAN);
}

// Глобальные слушатели (закрытие дропдаунов, перетаскивание слайдера) —
// регистрируем ровно один раз; они находят актуальные элементы при событии.
let globalListenersRegistered = false;

function registerGlobalListeners() {
  if (globalListenersRegistered) return;
  globalListenersRegistered = true;
  document.addEventListener("click", () => {
    document.querySelectorAll(".dropdown-menu.open").forEach((m) => m.classList.remove("open"));
  });
  document.addEventListener("mousemove", (e) => {
    if (sliderDragging) setSliderByClientX(e.clientX);
  });
  document.addEventListener("mouseup", () => { sliderDragging = false; });
}

/** Стиль из предпочтений профиля (нижний регистр) — выбор по умолчанию в шаге «Стиль». */
let preferredStyle = "";

/* ── Component ────────────────────────────────── */

export default function CreateCharacterPage() {
  const { user, loading } = useAuth();
  const { t, lang } = useT();
  const { mode: contentMode } = useContentMode();
  // Мост режима контента к module-scope функции генерации аватара.
  useEffect(() => { activeContentMode = contentMode; }, [contentMode]);
  // Стиль из предпочтений профиля: выбирается в шаге «Стиль», если пользователь его ещё не менял.
  useEffect(() => {
    const pref = (user?.preferences?.style ?? "").toLowerCase();
    preferredStyle = pref;
    if (!pref) return;
    const row = document.getElementById("style-row-container");
    const cards = row ? Array.from(row.querySelectorAll<HTMLElement>(".style-card")) : [];
    const first = cards[0];
    const match = cards.find((c) => (c.dataset.value ?? "").toLowerCase() === pref);
    if (match && first?.classList.contains("selected")) match.click();
  }, [user]);
  tr = t; // keep the module-level translator in sync for the HTML builders
  currentLang = lang;
  const router = useRouter();
  const initRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [premiumPopup, setPremiumPopup] = useState<{ limitType: PremiumLimitType; limit: number; used: number } | null>(null);
  const premiumPopupRef = useRef(setPremiumPopup);
  premiumPopupRef.current = setPremiumPopup;
  const { startGeneration } = useGeneration();

  // Префетчим thumb-картинки опций только на этой странице (раньше это делалось
  // глобально после логина и забивало сеть на всех страницах).
  usePrefetchAllOptions(!!user);
  const startGenRef = useRef(startGeneration);
  startGenRef.current = startGeneration;

  // Сборка + инициализация всей разметки визарда. Вынесена в ref, чтобы
  // вызывать и при монтировании, и при смене языка (полная перестройка DOM).
  const buildAndInitPageRef = useRef<() => void>(() => {});
  const prevLangRef = useRef(lang);
  buildAndInitPageRef.current = () => {
    const container = containerRef.current;
    if (!container) return;

    // Set HTML content via ref — React will never touch this DOM on re-renders
    container.innerHTML = buildContent();

    // Pre-load generation options (appearance, pose, scene, camera) so they're cached before Stage 09
    loadGenerationOptions();
    // Pre-load enabled image models so the avatar uses the admin-selected provider
    loadImageModels();

    // Загружаем каталог голосов (админка) и перестраиваем блок Voice в Шаге 2.
    // Если каталог пуст — остаётся захардкоженный фолбэк без voiceId (голос по умолчанию).
    catalogVoices = [];
    stopSample();
    onSampleState(renderSampleState);
    getVoices().then(populateVoiceCards).catch(() => {});

    // Load dynamic options from DB
    getCharacterOptions().then((allOpts) => {
      // STYLE cards
      const dbStyles = allOpts.filter((o) => o.category === "STYLE").sort((a, b) => a.order - b.order);
      if (dbStyles.length > 0) {
        const styleContainer = document.getElementById("style-row-container");
        if (styleContainer) {
          // Стиль из предпочтений профиля выбран по умолчанию (иначе первый).
          const prefIdx = dbStyles.findIndex((o) => o.name.toLowerCase() === preferredStyle);
          const selIdx = prefIdx >= 0 ? prefIdx : 0;
          styleContainer.innerHTML = dbStyles.map((s, i) => {
            const src = s.imageThumbUrl || s.imageUrl;
            const preview = stylePreview(s);
            // Зацикленное видео-превью стиля; без ролика — картинка из пака.
            const imgHtml = preview
              ? `<video src="${preview.video}" poster="${preview.poster}" class="style-card-img" autoplay muted loop playsinline preload="auto" aria-hidden="true"></video>`
              : src
                ? `<img src="${src}" alt="${s.name}" class="style-card-img" loading="lazy" decoding="async" />`
                : "";
            return `<div class="style-card ${i === selIdx ? "selected" : "unselected"}" data-value="${s.name}" data-generation-style="${s.generationStyle || ""}">
              ${imgHtml}<span class="name">${optionLabel(s, currentLang)}</span></div>`;
          }).join("");
          // muted из innerHTML не везде разрешает автозапуск (iOS Safari) — выставляем свойство явно.
          styleContainer.querySelectorAll<HTMLVideoElement>("video.style-card-img").forEach((v) => {
            v.muted = true;
            v.play().catch(() => {});
          });
          styleContainer.querySelectorAll<HTMLElement>(".style-card").forEach((card) => {
            card.onclick = () => {
              styleContainer.querySelectorAll(".style-card").forEach((c) => { c.classList.remove("selected"); c.classList.add("unselected"); });
              card.classList.remove("unselected");
              card.classList.add("selected");
              applyImageStyle();
            };
          });
          applyImageStyle();
        }
      }

      // HUMAN_RACE -> ethnicity (Stage 02)
      const humanRaceOpts = allOpts.filter((o) => o.category === "HUMAN_RACE" && !isMixedEthnicity(o.name)).sort((a, b) => a.order - b.order);
      if (humanRaceOpts.length > 0) {
        populateImageCards("ethnicity-grid-container", humanRaceOpts);
      } else {
        // Fallback to hardcoded
        const fallbackContainer = document.getElementById("ethnicity-grid-container");
        if (fallbackContainer) {
          fallbackContainer.innerHTML = ETHNICITIES.map((v) => `<div class="ethnicity-card" data-value="${v}"><span class="card-name">${v}</span></div>`).join("");
          fallbackContainer.querySelectorAll<HTMLElement>(".ethnicity-card").forEach((card) => {
            card.onclick = () => {
              fallbackContainer.querySelectorAll(".ethnicity-card").forEach((c) => c.classList.remove("selected"));
              card.classList.add("selected");
              fallbackContainer.classList.remove("field-error-ring");
            };
          });
        }
      }

      // FANTASY_RACE -> fantasyRace (Stage 02, optional). Показываем секцию
      // только если в админке заведены фэнтези-расы — как на странице генерации.
      const fantasyRaceOpts = allOpts.filter((o) => o.category === "FANTASY_RACE").sort((a, b) => a.order - b.order);
      if (fantasyRaceOpts.length > 0) {
        const section = document.getElementById("fantasy-race-section");
        if (section) section.style.display = "";
        populateImageCards("fantasy-race-grid-container", fantasyRaceOpts);
        // Взаимоисключение: выбор фэнтези-расы снимает выбор обычной этничности и наоборот.
        const ethGrid = document.getElementById("ethnicity-grid-container");
        const fanGrid = document.getElementById("fantasy-race-grid-container");
        fanGrid?.querySelectorAll<HTMLElement>(".ethnicity-card").forEach((card) => {
          card.addEventListener("click", () => {
            ethGrid?.querySelectorAll(".ethnicity-card").forEach((c) => c.classList.remove("selected"));
          });
        });
        ethGrid?.querySelectorAll<HTMLElement>(".ethnicity-card").forEach((card) => {
          card.addEventListener("click", () => {
            fanGrid?.querySelectorAll(".ethnicity-card").forEach((c) => c.classList.remove("selected"));
          });
        });
      }

      // HAIR_STYLE -> hairStyle (Stage 03)
      const hairStyleOpts = allOpts.filter((o) => o.category === "HAIR_STYLE").sort((a, b) => a.order - b.order);
      if (hairStyleOpts.length > 0) {
        populateImageCards("hairstyle-grid-container", hairStyleOpts);
      } else {
        const fallbackContainer = document.getElementById("hairstyle-grid-container");
        if (fallbackContainer) {
          fallbackContainer.innerHTML = HAIR_STYLES.map((v) => `<div class="ethnicity-card" data-value="${v}"><span class="card-name">${v}</span></div>`).join("");
          fallbackContainer.querySelectorAll<HTMLElement>(".ethnicity-card").forEach((card) => {
            card.onclick = () => {
              fallbackContainer.querySelectorAll(".ethnicity-card").forEach((c) => c.classList.remove("selected"));
              card.classList.add("selected");
              fallbackContainer.classList.remove("field-error-ring");
            };
          });
        }
      }

      // BODY_TYPE -> bodyType (Stage 04)
      const bodyTypeOpts = allOpts.filter((o) => o.category === "BODY_TYPE").sort((a, b) => a.order - b.order);
      if (bodyTypeOpts.length > 0) {
        populateImageCards("bodytype-grid-container", bodyTypeOpts);
      } else {
        const fallbackContainer = document.getElementById("bodytype-grid-container");
        if (fallbackContainer) {
          fallbackContainer.innerHTML = BODY_TYPES.map((v) => `<div class="ethnicity-card" data-value="${v}"><span class="card-name">${v}</span></div>`).join("");
          fallbackContainer.querySelectorAll<HTMLElement>(".ethnicity-card").forEach((card) => {
            card.onclick = () => {
              fallbackContainer.querySelectorAll(".ethnicity-card").forEach((c) => c.classList.remove("selected"));
              card.classList.add("selected");
              fallbackContainer.classList.remove("field-error-ring");
            };
          });
        }
      }
      // BREAST_SIZE / BUTT_SIZE -> карточки с картинками (Stage 04); без опций в БД
      // остаются статичные карточки из BREAST_SIZES / BUTT_SIZES.
      const breastOpts = allOpts.filter((o) => o.category === "BREAST_SIZE").sort((a, b) => a.order - b.order);
      if (breastOpts.length > 0) populateImageCards("breast-grid-container", breastOpts);
      const buttOpts = allOpts.filter((o) => o.category === "BUTT_SIZE").sort((a, b) => a.order - b.order);
      if (buttOpts.length > 0) populateImageCards("butt-grid-container", buttOpts);

      // Restore saved form state after all DB grids are populated
      restoreFormState();
    }).catch(() => {
      // Even on failure, try to restore
      restoreFormState();
    });

    // Dropdowns
    document.querySelectorAll<HTMLElement>(".dropdown-container").forEach((container) => {
      const btn = container.querySelector<HTMLElement>(".dropdown-btn");
      const menu = container.querySelector<HTMLElement>(".dropdown-menu");
      const valEl = container.querySelector<HTMLElement>(".val");
      btn?.addEventListener("click", (e) => {
        e.stopPropagation();
        document.querySelectorAll<HTMLElement>(".dropdown-menu.open").forEach((m) => { if (m !== menu) m.classList.remove("open"); });
        menu?.classList.toggle("open");
      });
      menu?.querySelectorAll<HTMLElement>(".dropdown-option").forEach((opt) => {
        opt.addEventListener("click", () => {
          // Отображаем переведённую подпись (textContent опции), а в data-selected
          // храним английское значение (data-value) — оно уходит в промпты/профиль.
          if (valEl) valEl.textContent = opt.textContent;
          container.dataset.selected = opt.dataset.value!;
          menu.classList.remove("open");
          // Язык/страна персонажа определяют язык образца голоса.
          if (container.dataset.field === "language" || container.dataset.field === "nationality") refreshVoiceSamples();
        });
      });
    });

    // Age slider — поэлементная привязка; перетаскивание обрабатывают
    // глобальные слушатели (registerGlobalListeners), общие для всех перестроек.
    setSliderValue(25);
    const thumb = document.querySelector<HTMLElement>(".slider-thumb");
    thumb?.addEventListener("mousedown", (e) => { e.preventDefault(); sliderDragging = true; });
    document.querySelector<HTMLElement>(".slider-track")?.addEventListener("click", (e) => {
      setSliderByClientX((e as MouseEvent).clientX);
    });

    // Clear name validation on input
    document.getElementById("input-name")?.addEventListener("input", () => {
      document.getElementById("input-name")?.classList.remove("field-error-ring");
    });

    // Navigation buttons (validate before forward navigation)
    document.querySelectorAll<HTMLElement>("[data-goto]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = parseInt(btn.dataset.goto!);
        if (isNaN(target)) return;

        const activeStage = document.querySelector(".stage-content.active");
        const currentStageNum = activeStage
          ? parseInt(activeStage.id.replace("stage-", "").replace("-content", ""))
          : 0;

        if (target > currentStageNum) {
          const result = validateStage(currentStageNum);
          if (!result.valid) {
            showValidationErrors(currentStageNum, result.errors);
            return;
          }
          clearValidationErrors(currentStageNum);
        }

        goToStage(target);
      });
    });

    // Возврат на пройденный шаг кликом по кружку/названию в левом меню и по точке
    // прогресса на мобильном. Вперёд так не перейти — только кнопкой Continue с проверкой.
    for (let i = 1; i <= 9; i++) {
      const row = document.getElementById(`stage-${pad(i)}-progress`);
      row?.addEventListener("click", () => {
        if (row.classList.contains("is-done")) goToStage(i);
      });
      row?.addEventListener("keydown", (e) => {
        if ((e.key === "Enter" || e.key === " ") && row.classList.contains("is-done")) {
          e.preventDefault();
          goToStage(i);
        }
      });
      const dot = document.getElementById(`mdot-${pad(i)}`);
      dot?.addEventListener("click", () => {
        if (dot.classList.contains("done")) goToStage(i);
      });
    }

    // Generate Random buttons
    document.querySelectorAll<HTMLElement>(".btn-generate").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.classList.contains("disabled")) return;
        const stageEl = btn.closest<HTMLElement>(".stage-content");
        if (!stageEl) return;
        const stageNum = parseInt(stageEl.id.replace("stage-", "").replace("-content", ""));
        if (!isNaN(stageNum)) randomizeStage(stageNum);
      });
    });

    // Reset buttons
    document.querySelectorAll<HTMLElement>(".btn-reset").forEach((btn) => {
      btn.addEventListener("click", () => {
        localStorage.removeItem(DRAFT_LS_KEY);
        previewImageUrl = null;
        previewImagePrompt = null;
        previewImageSeed = null;
        previewImageModel = null;
        pendingAvatarPrompt = null;
        pendingAvatarSeed = null;
        avatarGenerated = false;
        lastAvatarJobId = null;
        if (previewPollInterval) { clearInterval(previewPollInterval); previewPollInterval = null; }
        // Полная перезагрузка: повторное присвоение того же URL не перерисовывает
        // страницу надёжно (контент пропадает). reload() гарантированно
        // пересоздаёт визард с чистого черновика и возвращает на шаг 1.
        window.location.reload();
      });
    });

    // Submit
    document.getElementById("btn-submit")?.addEventListener("click", async () => {
      const submitBtn = document.getElementById("btn-submit");
      if (!submitBtn || submitBtn.classList.contains("disabled")) return;
      submitBtn.classList.add("disabled");
      submitBtn.textContent = tr("create.creating");
      try {
        const data = collectFormData();
        // Remove prompt fields — they're only used for image generation, not character creation API.
        // fantasyRace мапится в поле ethnicity (бэк нормализует elf/demon/… как ethnicity).
        const { ethnicityPrompt, hairStylePrompt, bodyTypePrompt, fantasyRace, fantasyRacePrompt, ...charData } = data;
        const newChar = await characters.create({
          ...charData,
          ethnicity: fantasyRace || charData.ethnicity,
          avatarUrl: previewImageUrl ?? undefined,
          // identity-промпт, seed и чекпоинт показанного аватара — чтобы картинки
          // персонажа в чате/генерации шли на той же модели и совпадали по образу.
          avatarPrompt: previewImagePrompt ?? undefined,
          avatarSeed: previewImageSeed ?? undefined,
          avatarModel: previewImageModel ?? undefined,
          contentMode: activeContentMode,
        });
        localStorage.removeItem(DRAFT_LS_KEY);
        const newChat = await chats.create(newChar.id);
        router.push(`/chat?sessionId=${newChat.id}`);
      } catch (err: unknown) {
        submitBtn.classList.remove("disabled");
        submitBtn.textContent = tr("create.bringToLife");
        if (err instanceof ApiError && premiumPopupFromError(err.body)) {
          premiumPopupRef.current(premiumPopupFromError(err.body)!);
        } else {
          const msg = err instanceof Error ? err.message : tr("create.errCreate");
          alert(msg);
        }
      }
    });

    initInteractive();
  };

  useEffect(() => {
    if (!user || initRef.current) return;
    initRef.current = true;

    // Bridge GenerationContext to module-level functions
    generationContextStartFn = startGenRef.current;
    premiumPopupFn = (p) => premiumPopupRef.current(p);
    // Глобальные слушатели регистрируем один раз — переживают перестройку разметки
    registerGlobalListeners();
    buildAndInitPageRef.current();

    // Cleanup on unmount
    return () => {
      if (previewPollInterval) {
        clearInterval(previewPollInterval);
        previewPollInterval = null;
      }
      generationContextStartFn = null;
      premiumPopupFn = null;
      stopSample();
      onSampleState(null);
      wantedVoice = null;
    };
  }, [user]);

  // Перестроение разметки при смене языка (после первого монтирования) —
  // с сохранением введённых данных и текущего шага.
  useEffect(() => {
    if (!initRef.current) return;
    if (prevLangRef.current === lang) return;
    prevLangRef.current = lang;
    const activeStage = document.querySelector(".stage-content.active");
    const curStage = activeStage
      ? parseInt(activeStage.id.replace("stage-", "").replace("-content", ""))
      : 1;
    saveFormState(curStage || 1);
    buildAndInitPageRef.current();
  }, [lang]);

  if (loading) return null;
  if (!user) { router.push("/login"); return null; }

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: PAGE_CSS }} />
      <div className="create-content" ref={containerRef} />
      {premiumPopup && (
        <PremiumPopup
          limitType={premiumPopup.limitType}
          limit={premiumPopup.limit}
          used={premiumPopup.used}
          onClose={() => setPremiumPopup(null)}
        />
      )}
    </>
  );
}
