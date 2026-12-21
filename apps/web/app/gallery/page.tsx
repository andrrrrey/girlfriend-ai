"use client";

import { styleFilterOptions } from "../../lib/styles";
import React, { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useAuth } from "../../context/auth";
import { styleFilterValue, useApplyPreferences } from "../../lib/preferences";
import FilterGroups from "../components/FilterGroups";
import { galleryFilterSections } from "../../lib/characterFilters";
import { getPublicGallery, getGalleryTags, likes, resizedMediaUrl, downloadJob } from "../../lib/api";
import { useRouter } from "next/navigation";
import type { GalleryItem } from "../../lib/api";
import AuthRequiredOverlay from "../components/AuthRequiredOverlay";
import FilterDropdown from "../components/FilterDropdown";
import LikeButton from "../components/LikeButton";
import ShareModal from "../components/ShareModal";
import ReportModal from "../components/ReportModal";
import type { TKey } from "../../lib/i18n";
import { useT } from "../../context/language";
import { useContentMode } from "../../context/contentMode";

const PAGE_CSS = `
  .gallery-content {
    position: relative;
    min-height: calc(100vh - 46px);
    padding: 28px 36px 60px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }

  .gallery-title-row {
    display: flex;
    align-items: center;
    justify-content: center;
    padding-top: 4px;
  }
  .gallery-title {
    font-weight: 700;
    font-size: 32px;
    line-height: 1.1;
    text-align: center;
  }
  .gallery-title .pink { color: #f95bad; }
  .gallery-title .white { color: #fff; }

  .gallery-tabs {
    display: flex;
    align-items: center;
    background: #252525;
    border-radius: 6px;
    padding: 3px;
    width: fit-content;
    align-self: center;
  }
  .gallery-tab {
    padding: 6px 20px;
    font-size: 12px;
    font-weight: 600;
    color: #969696;
    border-radius: 4px;
    cursor: pointer;
    transition: all 0.15s ease;
    white-space: nowrap;
    background: none;
    border: none;
    font-family: var(--font-main);
  }
  .gallery-tab.active {
    background: #1e1e1e;
    color: #fff;
  }

  .gallery-filter-row {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
  }

  .gallery-grid {
    display: grid;
    /* Не больше 6 колонок: на широких мониторах карточки растут, а не мельчают. */
    grid-template-columns: repeat(auto-fill, minmax(max(200px, calc((100% - 5 * 18px) / 6)), 1fr));
    gap: 18px;
    width: 100%;
  }

  .g-card-wrap {
    position: relative;
    width: 100%;
    aspect-ratio: 22 / 30;
  }
  .g-card-wrap:hover { z-index: 5; }

  .g-card {
    width: 100%;
    height: 100%;
    border-radius: 8px;
    border: 1px solid #313131;
    overflow: hidden;
    position: relative;
    cursor: pointer;
    flex-shrink: 0;
    background: #1e1e1e;
    transition: border-color 0.15s ease;
  }
  .g-card-wrap:hover .g-card { border-color: #5b5b5b; }

  .g-card-thumb {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .g-card-type-badge {
    position: absolute;
    top: 8px;
    left: 8px;
    height: 20px;
    background: rgba(9,9,9,0.65);
    backdrop-filter: blur(4px);
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 4px;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 6px;
    font-size: 9px;
    font-weight: 600;
    color: #fff;
    z-index: 3;
    white-space: nowrap;
  }

  .g-hover-panel {
    position: absolute;
    left: 0;
    top: 0;
    width: 100%;
    height: 100%;
    /* Фото при наведении не темнеет: подложка только у самих подписей и кнопок. */
    background: none;
    border: 1px solid transparent;
    border-radius: 8px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: flex-end;
    padding: 12px;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s ease;
    z-index: 4;
    gap: 8px;
  }
  .g-card-wrap:hover .g-hover-panel {
    opacity: 1;
    pointer-events: auto;
  }

  .g-hover-prompt {
    font-size: 10px;
    font-weight: 500;
    color: #fff;
    line-height: 1.3;
    width: 100%;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
    padding: 5px 8px;
    margin: 0;
    border-radius: 6px;
    background: rgba(9,9,9,0.6);
  }
  .g-hover-actions {
    display: flex;
    gap: 6px;
    width: 100%;
  }
  .g-hover-btn {
    flex: 1;
    height: 28px;
    border-radius: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    font-size: 10px;
    font-weight: 600;
    color: #fff;
    cursor: pointer;
    white-space: nowrap;
    border: none;
    font-family: var(--font-main);
  }
  .g-hover-btn.primary {
    background: linear-gradient(90deg, #f95bad, #ff0084);
  }
  .g-hover-btn.secondary {
    background: rgba(48,39,43,0.85);
    border: 1px solid rgba(255,255,255,0.12);
  }

  .g-card-top-actions {
    position: absolute;
    top: 8px;
    right: 8px;
    z-index: 10;
    display: flex;
    flex-direction: column;
    gap: 4px;
    opacity: 0;
    transition: opacity 0.2s ease;
  }
  .g-card-wrap:hover .g-card-top-actions { opacity: 1; }

  .g-card-skeleton {
    width: 100%;
    aspect-ratio: 22 / 30;
    border-radius: 8px;
    background: #1e1e1e;
    position: relative;
    overflow: hidden;
  }
  .g-card-skeleton::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.04) 50%, transparent 100%);
    animation: skeleton-shimmer 1.4s infinite;
  }
  @keyframes skeleton-shimmer {
    0% { transform: translateX(-100%); }
    100% { transform: translateX(100%); }
  }

  .gallery-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 16px;
    padding: 60px 0;
    color: #969696;
    font-size: 14px;
    width: 100%;
  }
  .gallery-empty svg { opacity: 0.3; }

  .g-lightbox {
    position: fixed;
    inset: 0;
    background: rgba(0,0,0,0.92);
    z-index: 9999;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: zoom-out;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s ease;
  }
  .g-lightbox.open {
    opacity: 1;
    pointer-events: auto;
  }
  .g-lightbox-media {
    max-width: 90vw;
    max-height: 90vh;
    border-radius: 8px;
    object-fit: contain;
    box-shadow: 0 0 60px rgba(0,0,0,0.8);
  }
  .g-lightbox-close {
    position: absolute;
    top: 20px;
    right: 20px;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: rgba(255,255,255,0.1);
    border: 1px solid rgba(255,255,255,0.2);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    color: #fff;
  }
  .g-lightbox-close:hover { background: rgba(255,255,255,0.2); }
  .g-lightbox-report {
    position: absolute;
    top: 20px;
    right: 72px;
    height: 40px;
    padding: 0 16px;
    border-radius: 20px;
    background: rgba(255,255,255,0.1);
    border: 1px solid rgba(255,255,255,0.2);
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    color: #fff;
    font-family: var(--font-main);
    font-size: 13px;
    font-weight: 600;
  }
  .g-lightbox-report:hover { background: rgba(227,100,102,0.25); border-color: rgba(227,100,102,0.5); }
  .g-lightbox-nav {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 48px;
    height: 48px;
    border-radius: 50%;
    background: rgba(255,255,255,0.1);
    border: 1px solid rgba(255,255,255,0.2);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    color: #fff;
    transition: background 0.15s ease;
  }
  .g-lightbox-nav:hover { background: rgba(249,91,173,0.35); }
  .g-lightbox-nav:disabled { opacity: 0.25; cursor: default; background: rgba(255,255,255,0.06); }
  .g-lightbox-nav.prev { left: 24px; }
  .g-lightbox-nav.next { right: 24px; }
  .g-lightbox-counter {
    position: absolute;
    bottom: 20px;
    left: 50%;
    transform: translateX(-50%);
    color: rgba(255,255,255,0.6);
    font-size: 12px;
    font-weight: 600;
  }
  .g-hover-char-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
  /* Не помещаются в ряд (узкая карточка, длинный перевод) — встают друг под друга, а не обрезаются. */
  .g-hover-char-actions .g-hover-btn { flex: 1 1 auto; padding: 0 8px; }
  .g-hover-char-name { font-size: 12px; font-weight: 700; color: #fff; margin: 0; padding: 4px 8px 4px 5px; border-radius: 6px; background: rgba(9,9,9,0.6); max-width: 100%; display: flex; align-items: center; gap: 6px; }
  .g-hover-char-name img { width: 18px; height: 18px; border-radius: 50%; object-fit: cover; }
  .g-lightbox-actions {
    position: absolute; left: 50%; bottom: 52px; transform: translateX(-50%);
    display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; max-width: calc(100% - 32px); z-index: 2;
  }
  .g-lightbox-action {
    height: 40px; padding: 0 16px; border-radius: 8px; display: flex; align-items: center; gap: 8px;
    background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2); color: #fff; cursor: pointer;
    font-family: var(--font-main); font-size: 13px; font-weight: 600; white-space: nowrap;
  }
  .g-lightbox-action:hover { background: rgba(249,91,173,0.3); border-color: rgba(249,91,173,0.5); }
  .g-lightbox-action.primary { background: #e40078; border-color: #e40078; }
  .g-lightbox-action.primary:hover { background: #f95bad; }
  .g-lightbox-action:disabled { opacity: 0.6; cursor: default; }
  .g-hover-panel { cursor: pointer; }
  .g-hover-btn.icon { flex: 0 0 28px; }
  .g-hover-btn.icon:hover { background: rgba(249,91,173,0.35); }

  @media (max-width: 768px) {
    .gallery-content { padding: 16px 16px 40px; gap: 14px; }
    .gallery-title { font-size: 22px; }
    .gallery-filter-row { flex-wrap: wrap; }
    .gallery-grid { grid-template-columns: repeat(2, 1fr); }
    .g-lightbox-nav { width: 40px; height: 40px; }
    .g-lightbox-nav.prev { left: 8px; }
    .g-lightbox-nav.next { right: 8px; }
  }
`;

/**
 * Видео в карточке. Во вкладке «Видео» ролики крутятся по кругу без звука; чтобы
 * браузер не декодировал всю ленту сразу, играют только те, что видны на экране.
 */
function GalleryVideo({ src, autoPlay }: { src: string; autoPlay: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v || !autoPlay) return;
    // React не всегда проставляет атрибут muted, а без него браузер запрещает автозапуск.
    v.muted = true;
    const io = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) v.play().catch(() => undefined);
      else v.pause();
    }, { threshold: 0.15 });
    io.observe(v);
    return () => { io.disconnect(); v.pause(); };
  }, [src, autoPlay]);
  return (
    <video ref={ref} className="g-card-thumb" src={src} muted loop preload="metadata" playsInline
      onError={(e) => { (e.currentTarget as HTMLVideoElement).style.display = "none"; }} />
  );
}

function GalleryCard({ item, onOpen, onShare, onReport, onDownload, likeStatus, autoPlayVideo }: { autoPlayVideo?: boolean; item: GalleryItem; onOpen: (item: GalleryItem) => void; onShare: (item: GalleryItem) => void; onReport: (item: GalleryItem) => void; onDownload: (item: GalleryItem) => void; likeStatus?: { liked: boolean; count: number } }) {
  const { t } = useT();
  const router = useRouter();
  const character = item.character;
  const url = item.output?.url;
  const prompt = item.input?.prompt || "";
  const isVideo = item.type === "video";

  return (
    <div className="g-card-wrap">
      {/* Клик по любому месту карточки (в т.ч. по hover-панели) открывает просмотр. */}
      <div className="g-hover-panel" onClick={() => { if (url) onOpen(item); }}>
        {character ? (
          <p className="g-hover-char-name">
            {character.avatarUrl && <img src={resizedMediaUrl(character.avatarUrl, { w: 64 }) ?? character.avatarUrl} alt="" />}
            {character.name}
          </p>
        ) : (
          prompt && <p className="g-hover-prompt">{prompt}</p>
        )}
        {character && (
          <div className="g-hover-char-actions">
            <button className="g-hover-btn primary" onClick={(e) => { e.stopPropagation(); router.push(`/chat?characterId=${character.id}`); }}>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2v-7z"/></svg>
              {t("gallery.chat")}
            </button>
            <button className="g-hover-btn secondary" title={t("gallery.generateWithCharacter")} onClick={(e) => { e.stopPropagation(); router.push(`/generation?characterId=${character.id}&tab=image`); }}>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"><path d="M8 2v3M8 11v3M2 8h3M11 8h3M4 4l1.5 1.5M10.5 10.5L12 12M4 12l1.5-1.5M10.5 5.5L12 4"/></svg>
              {t("gallery.generateShort")}
            </button>
          </div>
        )}
        <div className="g-hover-actions">
          <button className="g-hover-btn primary" onClick={(e) => { e.stopPropagation(); if (url) onOpen(item); }}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2"><circle cx="8" cy="8" r="6"/><path d="M6 5l5 3-5 3V5z" fill="currentColor" stroke="none"/></svg>
            {t("gallery.view")}
          </button>
          <button className="g-hover-btn secondary icon" title={t("gallery.share")} aria-label={t("gallery.share")} onClick={(e) => {
            e.stopPropagation();
            onShare(item);
          }}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none"><circle cx="12" cy="3" r="1.5" stroke="#fff" strokeWidth="1.2"/><circle cx="4" cy="8" r="1.5" stroke="#fff" strokeWidth="1.2"/><circle cx="12" cy="13" r="1.5" stroke="#fff" strokeWidth="1.2"/><path d="M5.5 9l5 3M10.5 4.5l-5 3" stroke="#fff" strokeWidth="1.2" strokeLinecap="round"/></svg>
          </button>
          <button
            className="g-hover-btn secondary icon"
            title={t("myai.download")}
            aria-label={t("myai.download")}
            onClick={(e) => { e.stopPropagation(); onDownload(item); }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10"/></svg>
          </button>
          <button
            className="g-hover-btn secondary icon"
            title={t("gallery.report")}
            aria-label={t("gallery.report")}
            onClick={(e) => { e.stopPropagation(); onReport(item); }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"><path d="M3 14V2.5"/><path d="M3 2.5h8.5l-1.8 3 1.8 3H3"/></svg>
          </button>
        </div>
      </div>
      <div className="g-card-top-actions">
        <div style={{
          width: 28, height: 28, background: "rgba(48,39,43,0.55)", backdropFilter: "blur(2px)",
          borderRadius: 6, display: "flex", alignItems: "center", justifyContent: "center",
        }}>
          <LikeButton targetType="gallery_item" targetId={item.jobId} size="sm" showCount={true} initialLiked={likeStatus?.liked || false} initialCount={likeStatus?.count || 0} />
        </div>
      </div>
      <div className="g-card" onClick={() => { if (url) onOpen(item); }}>
        {url ? (
          isVideo ? (
            <GalleryVideo src={url} autoPlay={!!autoPlayVideo} />
          ) : (
            <img className="g-card-thumb" src={resizedMediaUrl(url, { w: 400 }) ?? url} alt="" loading="lazy" decoding="async"
              onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
          )
        ) : (
          <div style={{ position: "absolute", inset: 0, background: "#1a1a1a", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#555" strokeWidth="1.5"><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><polyline points="21 15 16 10 5 21" /></svg>
          </div>
        )}
        <div className="g-card-type-badge">
          {isVideo ? (
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none"><path d="M2 5a2 2 0 012-2h6a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V5z" stroke="#fff" strokeWidth="1.2"/><path d="M12 6.5l3-2v7l-3-2V6.5z" stroke="#fff" strokeWidth="1.2" strokeLinejoin="round"/></svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none"><rect x="2" y="2" width="12" height="12" rx="2" stroke="#fff" strokeWidth="1.2"/><circle cx="5.5" cy="5.5" r="1" fill="#fff"/><path d="M2 11l3.5-3.5 2.5 2.5 2-2L14 11" stroke="#fff" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
          )}
          {isVideo ? t("media.video") : t("media.image")}
        </div>
      </div>
    </div>
  );
}

const PAGE_SIZE = 20;

export default function GalleryPage() {
  const { user, loading } = useAuth();
  const { t } = useT();
  const { mode: contentMode } = useContentMode();
  const STYLE_OPTIONS = styleFilterOptions(t, t("common.all"));
  const SORT_OPTIONS = [
    { value: "newest", label: t("filter.newest") },
    { value: "popular", label: t("filter.popular") },
  ];
  const [items, setItems] = useState<GalleryItem[]>([]);
  const [fetching, setFetching] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [page, setPage] = useState(1);
  const [activeTab, setActiveTab] = useState("all");
  const [style, setStyle] = useState("");
  const [sortBy, setSortBy] = useState("newest");
  const [tagGroups, setTagGroups] = useState<{ tag: string; group: string; count: number }[]>([]);
  const tags = useMemo(() => tagGroups.map((x) => x.tag), [tagGroups]);
  const filterSections = galleryFilterSections(tagGroups, t);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  // Предпочтения профиля: стиль — фильтр по умолчанию (теги профиля — теги
  // персонажей, у галереи свой словарь, поэтому берём только совпадающие).
  useApplyPreferences((prefs) => {
    const st = styleFilterValue(prefs.style);
    if (st) setStyle(st);
    if (prefs.tags?.length) setPendingPrefTags(prefs.tags.map((t) => t.toLowerCase()));
  });
  const [pendingPrefTags, setPendingPrefTags] = useState<string[] | null>(null);
  useEffect(() => {
    if (!pendingPrefTags || tags.length === 0) return;
    const match = tags.filter((t) => pendingPrefTags.includes(t.toLowerCase()));
    if (match.length) setSelectedTags(match);
    setPendingPrefTags(null);
  }, [pendingPrefTags, tags]);
  // Индекс открытой в лайтбоксе работы в items (листание стрелками/колесом).
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [shareItem, setShareItem] = useState<GalleryItem | null>(null);
  const router = useRouter();
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  // Скачивание через API: без Premium на изображении водяной знак, с Premium — оригинал.
  const handleDownload = useCallback(async (item: GalleryItem) => {
    setDownloadingId(item.jobId);
    try {
      await downloadJob(item.jobId);
    } catch {
      if (item.output?.url) window.open(item.output.url, "_blank");
    } finally {
      setDownloadingId(null);
    }
  }, []);
  const [reportItem, setReportItem] = useState<GalleryItem | null>(null);
  const wheelLockRef = useRef(0);
  const [likeStatuses, setLikeStatuses] = useState<Record<string, { liked: boolean; count: number }>>({});
  const sentinelRef = useRef<HTMLDivElement>(null);

  // Курсор следующей страницы: offset-пагинация «съезжала», когда в ленту
  // добавлялись новые работы, и уже показанные кадры повторялись.
  const cursorRef = useRef<string | null>(null);
  const fetchItems = useCallback((pageNum: number, append: boolean) => {
    if (append) setLoadingMore(true); else setFetching(true);
    if (!append) cursorRef.current = null;
    const params: Record<string, any> = { sortBy, page: pageNum, limit: PAGE_SIZE };
    if (append && cursorRef.current) params.cursor = cursorRef.current;
    if (activeTab !== "all") params.type = activeTab;
    if (style) params.style = style;
    if (selectedTags.length) params.tags = selectedTags;

    getPublicGallery(params)
      .then((data) => {
        const newItems = data.items || [];
        cursorRef.current = data.nextCursor ?? null;
        if (append) {
          setItems((prev) => {
            const seen = new Set(prev.map((i) => i.jobId));
            return [...prev, ...newItems.filter((i) => !seen.has(i.jobId))];
          });
        } else {
          setItems(newItems);
        }
        setHasMore(newItems.length >= PAGE_SIZE);
      })
      .catch(() => { if (!append) setItems([]); })
      .finally(() => { setFetching(false); setLoadingMore(false); });
  }, [activeTab, style, sortBy, selectedTags]);

  useEffect(() => {
    if (loading) return;
    setPage(1);
    setHasMore(true);
    fetchItems(1, false);
    // contentMode: перезагрузка галереи при переключении NSFW/SFW.
  }, [loading, activeTab, style, sortBy, selectedTags, contentMode]);

  useEffect(() => {
    if (!sentinelRef.current || !hasMore || fetching || loadingMore) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && hasMore && !loadingMore) {
        const nextPage = page + 1;
        setPage(nextPage);
        fetchItems(nextPage, true);
      }
    }, { threshold: 0.1 });
    observer.observe(sentinelRef.current);
    return () => observer.disconnect();
  }, [hasMore, fetching, loadingMore, page, fetchItems]);

  useEffect(() => {
    if (items.length === 0) return;
    const jobIds = items.map((i) => i.jobId);
    likes.batchStatus("gallery_item", jobIds)
      .then(setLikeStatuses)
      .catch(() => {});
  }, [items]);

  useEffect(() => {
    if (loading) return;
    getGalleryTags()
      .then(setTagGroups)
      .catch(() => setTagGroups([]));
  }, [loading]);

  const openLightbox = (item: GalleryItem) => {
    const idx = items.findIndex((i) => i.jobId === item.jobId);
    if (idx >= 0 && item.output?.url) setLightboxIndex(idx);
  };
  const lightboxItem = lightboxIndex != null ? items[lightboxIndex] ?? null : null;
  const canPrev = lightboxIndex != null && lightboxIndex > 0;
  const canNext = lightboxIndex != null && (lightboxIndex < items.length - 1);

  const stepLightbox = useCallback((dir: 1 | -1) => {
    setLightboxIndex((cur) => {
      if (cur == null) return cur;
      const next = cur + dir;
      if (next < 0 || next >= items.length) return cur;
      return next;
    });
  }, [items.length]);

  // Подгружаем следующую страницу, когда в лайтбоксе долистали почти до конца.
  useEffect(() => {
    if (lightboxIndex == null || !hasMore || loadingMore || fetching) return;
    if (lightboxIndex >= items.length - 3) {
      const nextPage = page + 1;
      setPage(nextPage);
      fetchItems(nextPage, true);
    }
  }, [lightboxIndex, items.length, hasMore, loadingMore, fetching, page, fetchItems]);

  // Клавиатура: ←/→ листают, Esc закрывает.
  useEffect(() => {
    if (lightboxIndex == null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") stepLightbox(1);
      else if (e.key === "ArrowLeft") stepLightbox(-1);
      else if (e.key === "Escape") setLightboxIndex(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxIndex, stepLightbox]);

  // Пока открыт лайтбокс, колесо листает фото, а не страницу под ним.
  const lightboxOpen = lightboxIndex != null;
  useEffect(() => {
    if (!lightboxOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [lightboxOpen]);

  // Колесо мыши листает (с троттлингом, чтобы один жест = одно фото).
  const onLightboxWheel = (e: React.WheelEvent) => {
    const delta = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(delta) < 8) return;
    const now = Date.now();
    if (now - wheelLockRef.current < 350) return;
    wheelLockRef.current = now;
    stepLightbox(delta > 0 ? 1 : -1);
  };

  if (loading) return null;

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: PAGE_CSS }} />
      <div className="gallery-content" style={{ position: "relative" }}>
        {!user && (
          <>
            <div style={{ position: "fixed", inset: 0, zIndex: 99, pointerEvents: "none" }}>
              <div style={{ position: "absolute", inset: 0, backdropFilter: "blur(20px)", WebkitBackdropFilter: "blur(20px)", pointerEvents: "auto" }} />
            </div>
            <div style={{ position: "fixed", inset: 0, zIndex: 100 }}>
              <AuthRequiredOverlay title={t("gallery.signInTitle")} subtitle={t("gallery.signInSubtitle")} />
            </div>
          </>
        )}

        <div className="gallery-title-row">
          <div className="gallery-title">
            <span className="pink">{t("gallery.titlePink")}</span><span className="white">{t("gallery.titleWhite")}</span>
          </div>
        </div>

        <div className="gallery-tabs">
          {[
            { key: "all", label: t("media.all") },
            { key: "image", label: t("media.image") },
            { key: "video", label: t("media.video") },
          ].map((tab) => (
            <button
              key={tab.key}
              className={`gallery-tab${activeTab === tab.key ? " active" : ""}`}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="gallery-filter-row">
          <FilterDropdown label={t("filter.style")} value={style} options={STYLE_OPTIONS} onChange={setStyle} />
          <FilterDropdown label={t("filter.sortBy")} value={sortBy} options={SORT_OPTIONS} onChange={setSortBy} />
        </div>

        <FilterGroups
          sections={filterSections}
          isSelected={(v) => selectedTags.includes(v)}
          onToggle={(tag) => setSelectedTags((prev) => (prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]))}
          onReset={() => setSelectedTags([])}
        />

        <div className="gallery-grid">
          {fetching ? (
            Array.from({ length: 10 }).map((_, i) => (
              <div className="g-card-skeleton" key={i} />
            ))
          ) : items.length === 0 ? (
            <div className="gallery-empty">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#969696" strokeWidth="1.5">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
              <span>{t("gallery.empty")}</span>
            </div>
          ) : (
            items.map((item) => (
              <GalleryCard key={item.jobId} item={item} onOpen={openLightbox} onShare={setShareItem} onReport={setReportItem} onDownload={handleDownload} likeStatus={likeStatuses[item.jobId]} autoPlayVideo={activeTab === "video"} />
            ))
          )}
          {loadingMore && Array.from({ length: 4 }).map((_, i) => (
            <div className="g-card-skeleton" key={`loading-${i}`} />
          ))}
          {hasMore && !fetching && <div ref={sentinelRef} style={{ width: "100%", height: 1 }} />}
        </div>

        <div
          className={`g-lightbox${lightboxItem ? " open" : ""}`}
          onWheel={onLightboxWheel}
          onClick={(e) => {
            if (!(e.target as HTMLElement).closest(".g-lightbox-media, .g-lightbox-nav, .g-lightbox-report, .g-lightbox-actions")) {
              setLightboxIndex(null);
            }
          }}
        >
          <button className="g-lightbox-close" onClick={() => setLightboxIndex(null)} aria-label="Close">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
          {lightboxItem && (
            <button className="g-lightbox-report" onClick={() => setReportItem(lightboxItem)}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3 14V2.5"/><path d="M3 2.5h8.5l-1.8 3 1.8 3H3"/></svg>
              {t("gallery.report")}
            </button>
          )}
          {lightboxItem && (
            <>
              <button className="g-lightbox-nav prev" disabled={!canPrev} onClick={() => stepLightbox(-1)} aria-label={t("gallery.prev")}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6" /></svg>
              </button>
              <button className="g-lightbox-nav next" disabled={!canNext} onClick={() => stepLightbox(1)} aria-label={t("gallery.next")}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18l6-6-6-6" /></svg>
              </button>
            </>
          )}
          <div>
            {lightboxItem?.output?.url && (
              lightboxItem.type === "video" ? (
                <video key={lightboxItem.jobId} className="g-lightbox-media" src={lightboxItem.output.url} controls autoPlay loop />
              ) : (
                // Полноэкранный просмотр — всегда оригинал, без webp-пережатия.
                <img
                  key={lightboxItem.jobId}
                  className="g-lightbox-media"
                  src={lightboxItem.output.url}
                  alt="Gallery"
                  decoding="async"
                  // Оригинал не загрузился — показываем крупный дериватив (1080px),
                  // а не иконку битой картинки.
                  onError={(e) => {
                    const img = e.currentTarget;
                    const fallback = resizedMediaUrl(lightboxItem.output?.url, { w: 1080 });
                    if (fallback && img.dataset.fallback !== "1" && fallback !== img.src) {
                      img.dataset.fallback = "1";
                      img.classList.remove("media-broken");
                      img.src = fallback;
                    }
                  }}
                />
              )
            )}
          </div>
          {lightboxItem && (
            <div className="g-lightbox-actions">
              <button className="g-lightbox-action" disabled={downloadingId === lightboxItem.jobId} onClick={() => handleDownload(lightboxItem)}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10"/></svg>
                {t("myai.download")}
              </button>
              {lightboxItem.character && (
                <>
                  <button className="g-lightbox-action primary" onClick={() => router.push(`/chat?characterId=${lightboxItem.character!.id}`)}>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2v-7z"/></svg>
                    {t("gallery.chat")}
                  </button>
                  <button className="g-lightbox-action" onClick={() => router.push(`/generation?characterId=${lightboxItem.character!.id}&tab=image`)}>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"><path d="M8 2v3M8 11v3M2 8h3M11 8h3M4 4l1.5 1.5M10.5 10.5L12 12M4 12l1.5-1.5M10.5 5.5L12 4"/></svg>
                    {t("gallery.generateWithCharacter")}
                  </button>
                </>
              )}
            </div>
          )}
          {lightboxItem && lightboxIndex != null && (
            <div className="g-lightbox-counter">{lightboxIndex + 1} / {hasMore ? `${items.length}+` : items.length}</div>
          )}
        </div>

        {reportItem && (
          <ReportModal
            targetType={reportItem.type === "video" ? "short" : "image"}
            targetId={reportItem.jobId}
            onClose={() => setReportItem(null)}
          />
        )}

        {shareItem && (
          <ShareModal
            url={`${window.location.origin}/share/${shareItem.jobId}`}
            onClose={() => setShareItem(null)}
          />
        )}
      </div>
    </>
  );
}
