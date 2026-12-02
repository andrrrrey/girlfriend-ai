"use client";

// Проигрыватель — статическая страница из public (rewrite в next.config.js), поэтому обычные <a>, не next/link.

/**
 * Витрина игр-свиданий (пакет студии квестов). Каждая игра — в двух видах:
 * «Игра» (визуальная новелла) и «Переписка»; оба открывают проигрыватель /play/<id>/game|chat
 * (public/quest-player, см. docs/games.md). Первая глава бесплатна, остальное — по Premium
 * (сервер сам отдаёт урезанную копию игры без подписки).
 */
import React, { useEffect, useState } from "react";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../context/auth";
import { useT } from "../../context/language";
import { useContentMode } from "../../context/contentMode";

interface GameCard {
  id: string;
  title: Record<string, string>;
  heroine: { name: Record<string, string>; age: number };
  views: string[];
  langs: string[];
  cover: string;
  chapters: { id: string; title: Record<string, string>; free: boolean }[];
  stats: { endings?: number };
}

interface Collection {
  ends: string[];
}

const CSS = `
.games-page { padding: 24px 32px; max-width: 1100px; width: 100%; box-sizing: border-box; margin: 0 auto;
  font-family: var(--font-main); color: #fff; }
.games-head { padding-bottom: 20px; border-bottom: 1px solid #252525; margin-bottom: 24px; }
.games-title { font-size: 28px; font-weight: 700; line-height: 1.1; margin: 0; }
.games-sub { font-size: 13px; font-weight: 500; color: var(--text-muted); margin-top: 8px; line-height: 1.5; max-width: 640px; }
.games-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 20px; }
.game-card { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; overflow: hidden;
  display: flex; flex-direction: column; }
.game-cover { position: relative; aspect-ratio: 4 / 5; background: #111; }
.game-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.game-badge { position: absolute; top: 12px; left: 12px; background: rgba(0,0,0,.65); border-radius: 999px;
  padding: 4px 10px; font-size: 12px; font-weight: 700; }
.game-progress { position: absolute; top: 12px; right: 12px; background: var(--accent); border-radius: 999px;
  padding: 4px 10px; font-size: 12px; font-weight: 700; }
.game-body { padding: 16px; display: flex; flex-direction: column; gap: 12px; flex: 1; }
.game-name { font-size: 20px; font-weight: 700; margin: 0; }
.game-heroine { font-size: 13px; color: var(--text-muted); }
.game-chapters { display: flex; flex-wrap: wrap; gap: 6px; }
.game-chapter { font-size: 12px; border: 1px solid var(--border); border-radius: 999px; padding: 3px 10px; color: #ddd;
  display: inline-flex; align-items: center; gap: 4px; }
.game-chapter.free { border-color: var(--accent); color: var(--accent); }
.game-note { font-size: 12px; color: var(--text-muted); line-height: 1.4; }
.game-actions { display: flex; gap: 8px; margin-top: auto; }
.game-btn { flex: 1; text-align: center; padding: 10px 12px; border-radius: 10px; font-weight: 700; font-size: 14px;
  text-decoration: none; color: #fff; background: var(--accent); }
.game-btn.ghost { background: transparent; border: 1px solid var(--border); }
.games-msg { padding: 32px; text-align: center; color: var(--text-muted); background: var(--surface);
  border: 1px solid var(--border); border-radius: 16px; }
@media (max-width: 768px) { .games-page { padding: 16px; } .games-grid { grid-template-columns: 1fr; } }
`;

function LockIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 018 0v4" />
    </svg>
  );
}

export default function GamesPage() {
  const { t, lang } = useT();
  const { user } = useAuth();
  const { isSfw } = useContentMode();
  const [games, setGames] = useState<GameCard[] | null>(null);
  const [error, setError] = useState(false);
  const [ends, setEnds] = useState<Record<string, number>>({});

  // Игры есть на русском и английском; остальные языки сайта играют по-английски.
  const gameLang = lang === "ru" ? "ru" : "en";
  const paid = !!user && user.subscription !== "free";

  useEffect(() => {
    apiFetch<GameCard[]>("/games")
      .then(setGames)
      .catch(() => setError(true));
  }, []);

  useEffect(() => {
    if (!user || !games?.length) return;
    let alive = true;
    Promise.all(
      games.map((g) =>
        apiFetch<Collection>(`/games/${g.id}/progress`)
          .then((c) => [g.id, c.ends.length] as const)
          .catch(() => [g.id, 0] as const),
      ),
    ).then((list) => alive && setEnds(Object.fromEntries(list)));
    return () => {
      alive = false;
    };
  }, [user, games]);

  const blocked = user && !user.isAdult ? t("games.adultOnly") : isSfw ? t("games.sfw") : null;

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="games-page">
        <div className="games-head">
          <h1 className="games-title">{t("games.title")}</h1>
          <div className="games-sub">
            {t("games.subtitle")}
            {lang !== "ru" && lang !== "en" ? ` ${t("games.langNote")}` : ""}
          </div>
        </div>

        {blocked ? (
          <div className="games-msg">{blocked}</div>
        ) : error ? (
          <div className="games-msg">{t("common.error")}</div>
        ) : !games ? (
          <div className="games-msg">{t("common.loading")}</div>
        ) : !games.length ? (
          <div className="games-msg">{t("games.empty")}</div>
        ) : (
          <div className="games-grid">
            {games.map((g) => {
              const title = g.title[gameLang] || g.title.en || g.id;
              const q = `?lang=${gameLang}`;
              const total = g.stats.endings || 0;
              return (
                <div className="game-card" key={g.id}>
                  <div className="game-cover">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={g.cover} alt={title} loading="lazy" />
                    <span className="game-badge">18+</span>
                    {user && total > 0 && (
                      <span className="game-progress">{t("games.endings", { a: ends[g.id] ?? 0, b: total })}</span>
                    )}
                  </div>
                  <div className="game-body">
                    <div>
                      <h2 className="game-name">{title}</h2>
                      <div className="game-heroine">{t("games.heroine", { name: g.heroine.name[gameLang] || Object.values(g.heroine.name)[0], age: g.heroine.age })}</div>
                    </div>
                    <div className="game-chapters">
                      {g.chapters.map((c) => (
                        <span key={c.id} className={`game-chapter${c.free ? " free" : ""}`}>
                          {!c.free && !paid && <LockIcon />}
                          {c.title[gameLang] || c.title.en}
                          {c.free && !paid ? ` · ${t("games.free")}` : ""}
                        </span>
                      ))}
                    </div>
                    {!paid && <div className="game-note">{t("games.premiumNote")}</div>}
                    <div className="game-actions">
                      {g.views.includes("game") && (
                        <a className="game-btn" href={`/play/${g.id}/game${q}`}>
                          {t("games.playNovel")}
                        </a>
                      )}
                      {g.views.includes("chat") && (
                        <a className="game-btn ghost" href={`/play/${g.id}/chat${q}`}>
                          {t("games.playChat")}
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
