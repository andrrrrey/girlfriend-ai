"use client";

import { styleFilterOptions } from "../lib/styles";
import React, { useState, useEffect, useCallback, useRef } from "react";
import { characters, auth, likes, resizedMediaUrl, resizedMediaSrcSet } from "../lib/api";
import type { Character } from "../lib/api";
import CharacterProfilePopup from "./components/CharacterProfilePopup";
import ShareModal from "./components/ShareModal";
import ReportModal from "./components/ReportModal";
import ScrollableTagsRow from "./components/ScrollableTagsRow";
import FilterDropdown from "./components/FilterDropdown";
import StoriesRail from "./components/StoriesRail";
import HeroSlider from "./components/HeroSlider";
import { formatTag } from "../lib/tags";
import { characterDescription, escapeHtml } from "../lib/characterDescription";
import { AGE_RANGES, styleFilterValue, useApplyPreferences } from "../lib/preferences";
import { useT } from "../context/language";
import { useContentMode } from "../context/contentMode";
import type { Lang, TKey } from "../lib/i18n";

/** Сколько персонажей грузить за раз (кратно 2/3/4/6 колонкам сетки). */
const CHARS_PAGE_SIZE = 24;
type CharFilters = { search?: string; style?: string; sortBy?: string; tags?: string[]; ageRange?: string };

type TFn = (key: TKey, vars?: Record<string, string | number>) => string;

const PAGE_CSS = `
    .content { position: relative; }
    .progress-bar { flex: 1; height: 2px; position: relative; }
    .progress-bar-inner { position: absolute; inset: 0; border-radius: 1px; }
    .progress-bar.active .progress-bar-inner { background: #f95bad; box-shadow: 0px 0px 5px 1px rgba(228,0,120,0.6); }
    .progress-bar.inactive { opacity: 0.7; }
    .progress-bar.inactive .progress-bar-inner { background: #46383e; border-radius: 1px; }
    /* Блоки идут в потоке под слайдером: высота баннера зависит от ширины экрана. */
    .characters-section {
      position: relative; margin: 32px 36px 0; scroll-margin-top: 16px;
      display: flex; flex-direction: column; gap: 16px;
    }
    .chars-header { display: flex; flex-direction: column; gap: 5px; max-width: 570px; }
    .chars-title { font-size: 32px; font-weight: 700; line-height: 1.1; }
    .chars-title .pink { color: #ff99ce; }
    /* Не больше 6 колонок: на широких мониторах карточки растут, а не мельчают. */
    .cards-row { --cards-gap: 18px; display: grid; grid-template-columns: repeat(auto-fill, minmax(max(200px, calc((100% - 5 * 18px) / 6)), 1fr)); gap: 18px; width: 100%; }
    .cards-load-more { display: flex; justify-content: center; align-items: center; min-height: 64px; width: 100%; }
    .cards-load-spinner { width: 28px; height: 28px; border: 2px solid #313131; border-top-color: #f95bad; border-radius: 50%; animation: cards-load-spin 0.8s linear infinite; }
    @keyframes cards-load-spin { to { transform: rotate(360deg); } }
    .card {
      border: 1px solid #313131; border-radius: 8px; width: 100%; height: 100%;
      overflow: hidden; position: relative; display: flex;
      flex-direction: column; justify-content: flex-end; padding: 8px; cursor: pointer;
    }
    .card-bg { position: absolute; inset: 0; pointer-events: none; border-radius: 8px; }
    .card-bg img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: 8px; }
    .card-overlay {
      position: absolute; inset: 0; border-radius: 8px;
      background: linear-gradient(to bottom, rgba(9,9,9,0) 56.167%, rgba(9,9,9,0.8) 100%);
    }
    .card-name { font-size: 20px; font-weight: 700; color: #fff; position: relative; z-index: 1; white-space: nowrap; line-height: 1.2; }
    .card-featured-wrap { position: relative; z-index: 1; width: 100%; aspect-ratio: 22 / 30; }
    .card-featured-wrap:hover { z-index: 5; }
    .hover-panel {
      position: absolute; left: 0; top: 0; width: 100%; height: 100%;
      background: rgba(9,9,9,0.75); backdrop-filter: blur(2px);
      border: 0.8px solid rgba(228,0,120,0.2); border-radius: 8px; overflow: hidden;
      display: flex; flex-direction: column; align-items: flex-start;
      justify-content: space-between; padding: 12px; gap: 8px;
      opacity: 0; pointer-events: none; transition: opacity 0.2s ease;
      z-index: 4;
    }
    .card-featured-wrap:hover .hover-panel { opacity: 1; pointer-events: auto; }
    .card-featured-wrap:hover .card.featured { border-color: #5b5b5b; }
    /* Полоски-индикатор листаемых картинок (сверху карточки, видны при наведении). */
    .card-featured-wrap .card-progress {
      position: absolute; top: 8px; left: 8px; right: 44px; z-index: 3;
      opacity: 0; transition: opacity 0.2s ease; pointer-events: none;
    }
    .card-featured-wrap:hover .card-progress { opacity: 1; }
    .card-bg img.card-slide { opacity: 0; transition: opacity 0.18s ease; }
    .card-bg img.card-slide.active { opacity: 1; }
    /* Инфо о персонаже показывается на соседней карточке (правой, у края ряда —
       левой): сама наведённая карточка не темнеет, на ней листаются картинки.
       Классы info-right/info-left ставит JS (см. attachCardHover). */
    .card-featured-wrap.info-right .hover-panel { left: calc(100% + var(--cards-gap)); }
    .card-featured-wrap.info-left .hover-panel { left: calc(-100% - var(--cards-gap)); }
    /* Панель на соседе только информирует: мышь проходит сквозь неё, поэтому при
       движении по ряду наведение переходит на следующую карточку. Кнопки
       View/Chat в этом режиме — на самой наведённой карточке. */
    .card-featured-wrap.info-right .hover-panel,
    .card-featured-wrap.info-left .hover-panel { pointer-events: none; }
    .card-featured-wrap.info-right .hover-panel .hover-actions,
    .card-featured-wrap.info-left .hover-panel .hover-actions { display: none; }
    .card-hover-actions {
      position: absolute; left: 8px; right: 8px; bottom: 38px; z-index: 3;
      display: none; gap: 6px; opacity: 0; transition: opacity 0.2s ease;
    }
    .card-featured-wrap.info-right .card-hover-actions,
    .card-featured-wrap.info-left .card-hover-actions { display: flex; }
    .card-featured-wrap:hover .card-hover-actions { opacity: 1; }
    .card-featured-wrap .card-actions {
      position: absolute; top: 8px; right: 8px; z-index: 10;
      flex-direction: column; align-items: flex-end; gap: 4px;
      opacity: 0; transition: opacity 0.2s ease; display: flex;
    }
    .card-featured-wrap:hover .card-actions { opacity: 1; }
    .hover-tags { display: flex; flex-wrap: wrap; gap: 4px; width: 100%; align-content: flex-start; }
    .hover-tag {
      background: rgba(255,153,206,0.6); backdrop-filter: blur(2px);
      border-radius: 4px; padding: 4px 8px; font-size: 8px; font-weight: 500; color: #fff; white-space: nowrap;
    }
    .hover-description { font-size: 10px; font-weight: 500; color: #fff; line-height: 1.3; width: 100%; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
    .hover-actions { display: flex; gap: 6px; width: 100%; }
    .hover-btn { flex: 1; height: 28px; border-radius: 4px; display: flex; align-items: center; justify-content: center; gap: 6px; font-size: 10px; font-weight: 600; color: #fff; cursor: pointer; white-space: nowrap; }
    .hover-btn.primary { background: linear-gradient(90deg, #f95bad, #ff0084); }
    .hover-btn.secondary { background: rgba(48,39,43,0.6); border: 1px solid rgba(255,255,255,0.12); }
    .hover-stats { display: flex; align-items: flex-start; justify-content: space-between; width: 100%; white-space: nowrap; }
    .hover-stat { display: flex; flex-direction: column; align-items: center; flex: 1; }
    .hover-stat-value { font-size: 16px; font-weight: 700; color: #fff; }
    .hover-stat-label { font-size: 7px; font-weight: 500; color: #848484; text-transform: uppercase; line-height: 1.2; }
    .card.featured { border-color: #5b5b5b; left: 0; z-index: 2; }
    .card-action-btn {
      width: 28px; height: 28px; background: rgba(48,39,43,0.4); backdrop-filter: blur(2px);
      border-radius: 8px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; cursor: pointer;
    }
    .card-more-wrap { position: relative; }
    .card-more-menu {
      display: none; position: absolute; top: 32px; right: 0;
      background: #1b1b2e; border: 1px solid #313131; border-radius: 8px;
      padding: 4px; min-width: 130px; z-index: 20; flex-direction: column; gap: 2px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.5);
    }
    .card-more-menu.open { display: flex; }
    .card-more-item {
      padding: 8px 10px; font-size: 11px; font-weight: 600; color: #fff;
      border-radius: 6px; cursor: pointer; display: flex; align-items: center; gap: 8px; white-space: nowrap;
    }
    .card-more-item:hover { background: rgba(255,255,255,0.08); }
    .card-progress { display: flex; gap: 3px; }
    .card-progress .progress-bar { flex: 1; height: 2px; }
    @media (max-width: 768px) {
      .content { padding-bottom: 24px; }
      .characters-section { margin: 24px 16px 0; }
      .chars-header { width: 100%; }
      .chars-title { font-size: 20px; }
      .cards-row { --cards-gap: 10px; grid-template-columns: repeat(2, 1fr); gap: 10px; }
      .card-name { font-size: 15px; }
    }
`;

/** Показывает i-ю картинку карточки и подсвечивает соответствующую полоску. */
function showSlide(wrap: HTMLElement, idx: number) {
  if (wrap.dataset.slide === String(idx)) return;
  wrap.dataset.slide = String(idx);
  wrap.querySelectorAll<HTMLElement>(".card-slide").forEach((img, i) => img.classList.toggle("active", i === idx));
  wrap.querySelectorAll<HTMLElement>(".card-progress .progress-bar").forEach((bar, i) => {
    bar.classList.toggle("active", i === idx);
    bar.classList.toggle("inactive", i !== idx);
  });
}

/**
 * Наведение на карточку (только устройства с мышью):
 *  - движение мыши по карточке листает её картинки (ширина делится на N зон);
 *  - инфо-панель наведённой карточки уезжает на соседнюю карточку того же ряда
 *    (правую, а у правого края ряда — левую) и затемняет её; мышь проходит
 *    сквозь панель (pointer-events: none), кнопки View/Chat — на самой карточке.
 * Возвращает функцию отписки.
 */
function attachCardHover(container: HTMLElement): () => void {
  if (typeof window === "undefined" || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    return () => {};
  }
  const sameRow = (a: Element | null, b: HTMLElement) =>
    a instanceof HTMLElement && a.classList.contains("card-featured-wrap") && a.offsetTop === b.offsetTop;

  const onEnter = (e: Event) => {
    const wrap = e.currentTarget as HTMLElement;
    wrap.classList.remove("info-right", "info-left");
    if (sameRow(wrap.nextElementSibling, wrap)) wrap.classList.add("info-right");
    else if (sameRow(wrap.previousElementSibling, wrap)) wrap.classList.add("info-left");
    // Нет соседей в ряду — панель остаётся на самой карточке (старое поведение).
  };
  const onMove = (e: Event) => {
    const wrap = e.currentTarget as HTMLElement;
    const card = wrap.querySelector<HTMLElement>(".card.featured");
    const me = e as MouseEvent;
    if (!card || !card.contains(me.target as Node)) return; // курсор над панелью у соседа
    const n = wrap.querySelectorAll(".card-slide").length;
    if (n < 2) return;
    const rect = card.getBoundingClientRect();
    const idx = Math.min(n - 1, Math.max(0, Math.floor(((me.clientX - rect.left) / rect.width) * n)));
    showSlide(wrap, idx);
  };
  const onLeave = (e: Event) => {
    const wrap = e.currentTarget as HTMLElement;
    showSlide(wrap, 0);
    wrap.classList.remove("info-right", "info-left");
  };

  const wraps = Array.from(container.querySelectorAll<HTMLElement>(".card-featured-wrap"));
  for (const w of wraps) {
    w.addEventListener("mouseenter", onEnter);
    w.addEventListener("mousemove", onMove);
    w.addEventListener("mouseleave", onLeave);
  }
  return () => {
    for (const w of wraps) {
      w.removeEventListener("mouseenter", onEnter);
      w.removeEventListener("mousemove", onMove);
      w.removeEventListener("mouseleave", onLeave);
    }
  };
}

function buildDynamicCards(chars: Character[], likeStatuses: Record<string, { liked: boolean; count: number }>, t: TFn, lang: Lang): string {
  if (!chars || chars.length === 0) return "";
  return chars
    .map((char, index) => {
      const p = (char.personality as Record<string, unknown> | null) || {};
      const age = p["age"] ? ` ${p["age"]}` : "";
      const label = `${char.name}${age}`;
      const description = characterDescription(p);
      const rawTags = (p["tags"] as string[]) || (p["traits"] as string[]) || char.tags || [];
      const tagsHtml = rawTags.slice(0, 7).map((t) => `<span class="hover-tag">${formatTag(String(t), lang)}</span>`).join("");
      const descHtml = description
        ? `<p class="hover-description">${escapeHtml(description.slice(0, 140))}${description.length > 140 ? "…" : ""}</p>`
        : `<p class="hover-description" style="color:#969696;">${t("home.noDescYet")}</p>`;
      // До 3 картинок: аватар + последние генерации; листаются движением мыши.
      const slides = (char.previewImages?.length ? char.previewImages : [char.avatarUrl]).filter((u): u is string => !!u).slice(0, 3);
      const bgContent = slides.length
        ? slides.map((url, i) => {
            const srcSet = resizedMediaSrcSet(url, [400, 768]);
            return `<img class="card-slide${i === 0 ? " active" : ""}" src="${resizedMediaUrl(url, { w: 400 }) ?? url}"${srcSet ? ` srcset="${srcSet}" sizes="(max-width: 768px) 50vw, 400px"` : ""} loading="lazy" decoding="async" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:center top;border-radius:8px;" alt="${i === 0 ? char.name : ""}" />`;
          }).join("")
        : `<div style="position:absolute;inset:0;width:100%;height:100%;background:linear-gradient(135deg,#2d1b3d 0%,#1a0a2e 50%,#0d0d1a 100%);border-radius:8px;"></div>`;
      const progressHtml = slides.length > 1
        ? `<div class="card-progress">${slides.map((_, i) => `<div class="progress-bar ${i === 0 ? "active" : "inactive"}"><div class="progress-bar-inner"></div></div>`).join("")}</div>`
        : "";
      const isLiked = likeStatuses[char.id]?.liked || false;
      const likeCount = likeStatuses[char.id]?.count || 0;
      const heartFill = isLiked ? "#f95bad" : "none";
      const heartStroke = isLiked ? "#f95bad" : "#fff";
      return `
<div class="card-featured-wrap" data-char-idx="${index}" data-char-id="${char.id}">
  <div class="hover-panel">
    <div class="hover-tags">${tagsHtml}</div>
    ${descHtml}
    <div class="hover-stats">
      <div class="hover-stat"><span class="hover-stat-value">${likeCount}</span><span class="hover-stat-label">${t("home.likes")}</span></div>
      <div class="hover-stat"><span class="hover-stat-value">—</span><span class="hover-stat-label">${t("home.comments")}</span></div>
      <div class="hover-stat"><span class="hover-stat-value">—</span><span class="hover-stat-label">${t("home.generated")}</span></div>
    </div>
    <div class="hover-actions">
      <div class="hover-btn primary" data-action="view">${t("home.view")}</div>
      <div class="hover-btn secondary" data-action="chat">${t("home.chat")}</div>
    </div>
  </div>
  <div class="card-actions">
    <div class="card-action-btn card-like-btn" data-char-id="${char.id}"><svg width="16" height="16" viewBox="0 0 16 16" fill="${heartFill}"><path d="M8 13.5S2 9.5 2 6a3 3 0 015.5-1.7h1A3 3 0 0114 6c0 3.5-6 7.5-6 7.5z" stroke="${heartStroke}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
    <div class="card-more-wrap">
      <div class="card-action-btn card-more-btn" data-char-id="${char.id}"><svg width="16" height="16" viewBox="0 0 16 16" fill="#fff"><circle cx="8" cy="3.5" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="8" cy="12.5" r="1.3"/></svg></div>
      <div class="card-more-menu" data-char-id="${char.id}">
        <div class="card-more-item" data-action="share" data-char-id="${char.id}">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><circle cx="12" cy="3" r="1.5" stroke="#fff" stroke-width="1.2"/><circle cx="4" cy="8" r="1.5" stroke="#fff" stroke-width="1.2"/><circle cx="12" cy="13" r="1.5" stroke="#fff" stroke-width="1.2"/><path d="M5.5 9l5 3M10.5 4.5l-5 3" stroke="#fff" stroke-width="1.2" stroke-linecap="round"/></svg>
          ${t("gallery.share")}
        </div>
        <div class="card-more-item" data-action="report" data-char-id="${char.id}">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M3 2v12" stroke="#fff" stroke-width="1.2" stroke-linecap="round"/><path d="M3 2.5h8l-1.5 3L11 8.5H3" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg>
          ${t("home.report")}
        </div>
      </div>
    </div>
  </div>
  ${progressHtml}
  <div class="card-hover-actions">
    <div class="hover-btn primary" data-action="view">${t("home.view")}</div>
    <div class="hover-btn secondary" data-action="chat">${t("home.chat")}</div>
  </div>
  <div class="card featured">
    <div class="card-bg">${bgContent}<div class="card-overlay"></div></div>
    <div class="card-name">${label}</div>
  </div>
</div>`;
    })
    .join("\n");
}

export default function HomePage() {
  const { t, lang } = useT();
  const { mode: contentMode } = useContentMode();
  const STYLE_OPTIONS = styleFilterOptions(t, t("home.filterAll"));
  const SORT_OPTIONS = [
    { value: "newest", label: t("home.sortNewest") },
    { value: "oldest", label: t("home.sortOldest") },
    { value: "name", label: t("home.sortName") },
  ];
  const [chars, setChars] = useState<Character[]>([]);
  // Постраничная подгрузка: первая страница при смене фильтров, следующие —
  // когда низ списка подходит к экрану (sentinel + IntersectionObserver).
  const [total, setTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const pageRef = useRef(1);
  const reqIdRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const filtersRef = useRef<CharFilters>({});
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const [selectedChar, setSelectedChar] = useState<Character | null>(null);
  const [shareCharId, setShareCharId] = useState<string | null>(null);
  const [reportCharId, setReportCharId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [style, setStyle] = useState("");
  const [sortBy, setSortBy] = useState("newest");
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [ageRange, setAgeRange] = useState("");
  const AGE_OPTIONS = [{ value: "", label: t("home.filterAll") }, ...AGE_RANGES.map((a) => ({ value: a, label: a }))];
  // Предпочтения профиля — фильтры по умолчанию (один раз после загрузки профиля).
  useApplyPreferences((prefs) => {
    const st = styleFilterValue(prefs.style);
    if (st) setStyle(st);
    if (prefs.ageRange) setAgeRange(prefs.ageRange);
    if (prefs.tags?.length) setSelectedTags(prefs.tags);
  });
  const [likeStatuses, setLikeStatuses] = useState<Record<string, { liked: boolean; count: number }>>({});
  const likeStatusesRef = useRef(likeStatuses);
  likeStatusesRef.current = likeStatuses;
  const searchTimer = useRef<NodeJS.Timeout | null>(null);
  const charsRef = useRef<Character[]>(chars);
  charsRef.current = chars;

  const queryFor = (f: CharFilters, page: number) => ({
    search: f.search || undefined,
    style: f.style || undefined,
    ageRange: f.ageRange || undefined,
    sortBy: f.sortBy || "newest",
    tags: f.tags?.length ? f.tags : undefined,
    page,
    limit: CHARS_PAGE_SIZE,
  });

  /** Первая страница под новые фильтры (заменяет список). */
  const fetchChars = useCallback(async (params?: CharFilters) => {
    const f = params ?? {};
    filtersRef.current = f;
    const reqId = ++reqIdRef.current;
    pageRef.current = 1;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    try {
      const result = await characters.listPublic(queryFor(f, 1));
      if (reqId !== reqIdRef.current) return; // фильтры уже сменились
      setChars(result.items);
      setTotal(result.total);
    } catch {
      try {
        const result = await characters.listPublic({ page: 1, limit: CHARS_PAGE_SIZE });
        if (reqId !== reqIdRef.current) return;
        filtersRef.current = {};
        setChars(result.items);
        setTotal(result.total);
      } catch {}
    }
  }, []);

  /** Следующая страница (дописывает в конец, без дублей). */
  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current) return;
    if (charsRef.current.length >= totalRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const reqId = reqIdRef.current;
    const nextPage = pageRef.current + 1;
    try {
      const result = await characters.listPublic(queryFor(filtersRef.current, nextPage));
      if (reqId !== reqIdRef.current) return;
      pageRef.current = nextPage;
      setTotal(result.total);
      const prev = charsRef.current;
      const seen = new Set(prev.map((c) => c.id));
      const fresh = result.items.filter((c) => !seen.has(c.id));
      if (fresh.length) setChars([...prev, ...fresh]);
      // Пустая страница — дальше грузить нечего (total мог устареть).
      else setTotal(prev.length);
    } catch {
      // Сеть — попробуем при следующем срабатывании наблюдателя.
    } finally {
      if (reqId === reqIdRef.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, []);

  const totalRef = useRef(0);
  totalRef.current = total;
  const hasMore = chars.length < total;

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) loadMore(); },
      { rootMargin: "800px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
    // chars.length: после дозагрузки sentinel может всё ещё быть в зоне видимости —
    // пересоздаём наблюдатель, чтобы он сработал снова.
  }, [hasMore, loadMore, chars.length]);

  useEffect(() => {
    // Теги зависят от режима контента (SFW/NSFW) — перезапрашиваем при переключении.
    characters.getTags()
      .then((t) => setTags(t))
      .catch(() => {});
  }, [contentMode]);

  useEffect(() => {
    // Лайки — только для новых карточек (после дозагрузки), остальные уже есть.
    const ids = chars.map((c) => c.id).filter((id) => !(id in likeStatusesRef.current));
    if (ids.length === 0) return;
    likes.batchStatus("character", ids)
      .then((st) => {
        // Отсутствующие в ответе — «не лайкнут», чтобы не запрашивать их снова.
        const merged: typeof st = {};
        for (const id of ids) merged[id] = st[id] ?? { liked: false, count: 0 };
        setLikeStatuses((prev) => ({ ...prev, ...merged }));
      })
      .catch(() => {});
  }, [chars]);

  useEffect(() => {
    fetchChars({ search: searchQuery, style, sortBy, tags: selectedTags, ageRange });
    // contentMode в зависимостях: при переключении NSFW/SFW список перезагружается.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [style, sortBy, selectedTags, ageRange, fetchChars, contentMode]);

  const handleSearchChange = (val: string) => {
    setSearchQuery(val);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      fetchChars({ search: val, style, sortBy, tags: selectedTags, ageRange });
    }, 300);
  };

  const handleTagToggle = (tag: string) => {
    if (tag === "__ALL__") {
      setSelectedTags([]);
    } else {
      setSelectedTags((prev) =>
        prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
      );
    }
  };

  const handleOpenProfile = useCallback(async (id: string) => {
    const existing = charsRef.current.find((c) => c.id === id);
    if (existing) {
      setSelectedChar(existing);
      return;
    }
    try {
      const full = await characters.getOne(id);
      setSelectedChar(full);
    } catch {}
  }, []);

  const dynamicCardsHtml = buildDynamicCards(chars, likeStatuses, t, lang);

  const handleCardClick = useCallback((e: MouseEvent) => {
    const target = e.target as HTMLElement;

    // Three-dots: toggle the share/report menu.
    const moreBtn = target.closest(".card-more-btn") as HTMLElement | null;
    if (moreBtn) {
      e.preventDefault();
      e.stopPropagation();
      const menu = moreBtn.parentElement?.querySelector(".card-more-menu");
      const willOpen = menu ? !menu.classList.contains("open") : false;
      document.querySelectorAll(".card-more-menu.open").forEach((m) => m.classList.remove("open"));
      if (menu && willOpen) menu.classList.add("open");
      return;
    }

    // Menu item: Share → open the copy-link popup for this character.
    const shareItem = target.closest('.card-more-item[data-action="share"]') as HTMLElement | null;
    if (shareItem) {
      e.preventDefault();
      e.stopPropagation();
      document.querySelectorAll(".card-more-menu.open").forEach((m) => m.classList.remove("open"));
      if (shareItem.dataset.charId) setShareCharId(shareItem.dataset.charId);
      return;
    }

    // Menu item: Report → open the report popup for this character.
    const reportItem = target.closest('.card-more-item[data-action="report"]') as HTMLElement | null;
    if (reportItem) {
      e.preventDefault();
      e.stopPropagation();
      document.querySelectorAll(".card-more-menu.open").forEach((m) => m.classList.remove("open"));
      if (reportItem.dataset.charId) setReportCharId(reportItem.dataset.charId);
      return;
    }

    const likeBtn = target.closest(".card-like-btn") as HTMLElement | null;
    if (likeBtn) {
      e.preventDefault();
      e.stopPropagation();
      const charId = likeBtn.dataset.charId;
      if (charId) {
        likes.toggle("character", charId).then((result) => {
          setLikeStatuses((prev) => ({ ...prev, [charId]: result }));
        }).catch(() => {});
      }
      return;
    }
    if (target.closest(".card-action-btn")) return;
    const chatBtn = target.closest('.hover-btn[data-action="chat"]') as HTMLElement | null;
    if (chatBtn) {
      e.preventDefault();
      const wrap = chatBtn.closest(".card-featured-wrap") as HTMLElement | null;
      if (wrap?.dataset.charId) {
        window.location.href = `/chat?characterId=${wrap.dataset.charId}`;
      }
      return;
    }
    const wrap = target.closest(".card-featured-wrap") as HTMLElement | null;
    if (!wrap) return;
    const idx = Number(wrap.dataset.charIdx);
    if (!isNaN(idx) && charsRef.current[idx]) {
      setSelectedChar(charsRef.current[idx]);
    }
  }, []);

  useEffect(() => {
    const container = document.getElementById("cards-row-dynamic");
    if (!container) return;
    // Пустой результат (поиск/фильтр) тоже рендерим — иначе оставались старые карточки.
    container.innerHTML = dynamicCardsHtml;
    container.addEventListener("click", handleCardClick as EventListener);
    const detachHover = attachCardHover(container);
    return () => {
      container.removeEventListener("click", handleCardClick as EventListener);
      detachHover();
    };
  }, [dynamicCardsHtml, handleCardClick]);

  // Close any open card menu when clicking outside of it.
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest(".card-more-wrap")) {
        document.querySelectorAll(".card-more-menu.open").forEach((m) => m.classList.remove("open"));
      }
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, []);

  // Open the character profile popup if the page was opened via a shared link (?character=<id>).
  useEffect(() => {
    const cid = new URLSearchParams(window.location.search).get("character");
    if (cid) handleOpenProfile(cid);
  }, [handleOpenProfile]);

  return (
    <>
      <style>{PAGE_CSS}</style>
      <div className="content">
        <HeroSlider title={t("home.heroTitle")} />

        <StoriesRail onOpenProfile={handleOpenProfile} />

        <div id="characters" className="characters-section">
          <div className="chars-header">
            <div className="section-label" style={{ fontSize: 10, fontWeight: 500, textTransform: "uppercase", color: "#969696" }}>{t("home.charactersLabel")}</div>
            <h2 className="chars-title"><span className="pink">{t("home.choosePartner")}</span>{t("home.forToday")}</h2>
          </div>

          {/* Filter bar */}
          <div style={{ display: "flex", flexDirection: "column", gap: 12, width: "100%" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", flexWrap: "wrap" }}>
              {/* Search input */}
              <div className="filter-search">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                  <circle cx="7" cy="7" r="4.5" stroke="#848484" strokeWidth="1.2"/>
                  <path d="M10.5 10.5L13.5 13.5" stroke="#848484" strokeWidth="1.2" strokeLinecap="round"/>
                </svg>
                <input
                  type="text"
                  placeholder={t("common.search")}
                  value={searchQuery}
                  onChange={(e) => handleSearchChange(e.target.value)}
                />
              </div>

              <div style={{ width: 1, height: 20, background: "#313131", flexShrink: 0 }} />

              {/* Filter dropdowns */}
              <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
                <FilterDropdown label={t("home.filterStyle")} value={style} options={STYLE_OPTIONS} onChange={setStyle} />
                <FilterDropdown label={t("home.filterAge")} value={ageRange} options={AGE_OPTIONS} onChange={setAgeRange} />
                <FilterDropdown label={t("home.filterSortBy")} value={sortBy} options={SORT_OPTIONS} onChange={setSortBy} />
              </div>
            </div>

            {/* Dynamic tags */}
            <ScrollableTagsRow
              tags={tags.map((t) => t.tag)}
              selectedTags={selectedTags}
              onTagToggle={handleTagToggle}
              formatLabel={(tag) => formatTag(tag, lang)}
              layout="rows"
            />
          </div>

          {/* Character cards rendered dynamically */}
          <div id="cards-row-dynamic" className="cards-row" />
          {hasMore && (
            <div ref={sentinelRef} className="cards-load-more" aria-hidden={!loadingMore}>
              {loadingMore && <span className="cards-load-spinner" />}
            </div>
          )}
        </div>
      </div>

      <CharacterProfilePopup
        character={selectedChar}
        onClose={() => setSelectedChar(null)}
        onLikeChange={(charId, liked, count) =>
          setLikeStatuses((prev) => ({ ...prev, [charId]: { liked, count } }))
        }
      />

      {shareCharId && (
        <ShareModal
          url={`${window.location.origin}/?character=${shareCharId}`}
          onClose={() => setShareCharId(null)}
        />
      )}

      {reportCharId && (
        <ReportModal
          characterId={reportCharId}
          onClose={() => setReportCharId(null)}
        />
      )}
    </>
  );
}
