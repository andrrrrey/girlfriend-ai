"use client";

/**
 * Админка игр-свиданий: установленные игры, версии, включение на витрине и порядок.
 * Установка и обновление — из пакета студии командой games:import (docs/games.md).
 */
import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "../../../context/auth";
import { apiFetch } from "../../../lib/api";
import { adminStyles } from "../admin-styles";
import { AdminTabs } from "../AdminTabs";

interface AdminGame {
  id: string;
  title: Record<string, string>;
  activeVersion: string;
  prevVersion: string | null;
  enabled: boolean;
  sort: number;
  importedAt: string;
  exportedAt: string | null;
  heroine: { name: string; age: number };
  chapters: { id: string; title: Record<string, string>; free: boolean; nodes: number }[];
  stats: Record<string, unknown>;
  cover: string;
  players: number;
}

const cell: React.CSSProperties = { padding: "10px 8px", borderBottom: "1px solid #252525", fontSize: 12, color: "#ddd", verticalAlign: "top" };
const head: React.CSSProperties = { ...cell, color: "#969696", fontWeight: 600, textAlign: "left" };

export default function AdminGamesPage() {
  const { user, loading } = useAuth();
  const [games, setGames] = useState<AdminGame[]>([]);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setGames(await apiFetch<AdminGame[]>("/admin/games"));
      setError("");
    } catch (err: any) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    if (!loading && user?.role === "admin") load();
  }, [loading, user, load]);

  const update = async (id: string, patch: { enabled?: boolean; sort?: number }) => {
    try {
      await apiFetch(`/admin/games/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
      setGames((list) => list.map((g) => (g.id === id ? { ...g, ...patch } : g)));
    } catch (err: any) {
      setError(err.message);
    }
  };

  if (loading) return <div style={adminStyles.page}><p style={{ color: "#aaa" }}>Загрузка...</p></div>;
  if (!user || user.role !== "admin") {
    return (
      <div style={adminStyles.page}>
        <div style={adminStyles.card}>
          <h1 style={adminStyles.title}>Доступ запрещён</h1>
          <p style={{ color: "#aaa" }}>Требуются права администратора.</p>
          <Link href="/" style={adminStyles.link}>На главную</Link>
        </div>
      </div>
    );
  }

  return (
    <div style={adminStyles.page}>
      <div style={adminStyles.containerWide}>
        <AdminTabs active="games" />
        <div style={adminStyles.card}>
          <h1 style={adminStyles.title}>Игры-свидания</h1>
          <p style={{ ...adminStyles.subtitle, fontSize: 12, lineHeight: 1.5 }}>
            Игры приходят пакетом из студии квестов. Установка и обновление:{" "}
            <code>pnpm --filter api games:import &lt;папка пакета&gt;</code> — проверяет целостность, заливает файлы
            в S3 и переключает версию. Без Premium доступны только бесплатные главы.
          </p>
          {error && <div style={adminStyles.error}>{error}</div>}
          {!games.length ? (
            <p style={{ color: "#aaa", fontSize: 12 }}>Игр пока нет.</p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th style={head}></th>
                    <th style={head}>Игра</th>
                    <th style={head}>Главы</th>
                    <th style={head}>Версия</th>
                    <th style={head}>Игроков</th>
                    <th style={head}>Порядок</th>
                    <th style={head}>На витрине</th>
                  </tr>
                </thead>
                <tbody>
                  {games.map((g) => (
                    <tr key={g.id}>
                      <td style={cell}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={g.cover} alt="" style={{ width: 56, height: 70, objectFit: "cover", borderRadius: 6 }} />
                      </td>
                      <td style={cell}>
                        <div style={{ fontWeight: 700, color: "#fff" }}>{g.title.ru || g.id}</div>
                        <div style={{ color: "#969696" }}>{g.id} · {g.heroine.name}, {g.heroine.age}</div>
                        <div style={{ color: "#969696" }}>
                          сцен {String(g.stats.nodes ?? "—")} · финалов {String(g.stats.endings ?? "—")} · картинок{" "}
                          {String(g.stats.images ?? "—")} · роликов {String(g.stats.videos ?? "—")}
                        </div>
                        <div style={{ marginTop: 6, display: "flex", gap: 10 }}>
                          <a href={`/play/${g.id}/game`} target="_blank" rel="noreferrer" style={adminStyles.link}>Игра</a>
                          <a href={`/play/${g.id}/chat`} target="_blank" rel="noreferrer" style={adminStyles.link}>Переписка</a>
                          <a href={`/play/${g.id}/game?auto=best`} target="_blank" rel="noreferrer" style={adminStyles.link}>Автопрохождение</a>
                        </div>
                      </td>
                      <td style={cell}>
                        {g.chapters.map((c) => (
                          <div key={c.id}>
                            {c.title.ru} — {c.nodes} сц. {c.free ? <b style={{ color: "#f95bad" }}>бесплатно</b> : "Premium"}
                          </div>
                        ))}
                      </td>
                      <td style={cell}>
                        <div style={{ color: "#fff" }}>{g.activeVersion}</div>
                        <div style={{ color: "#969696" }}>собрана {g.exportedAt || "—"}</div>
                        <div style={{ color: "#969696" }}>установлена {new Date(g.importedAt).toLocaleString("ru-RU")}</div>
                        {g.prevVersion && <div style={{ color: "#969696" }}>прежняя {g.prevVersion}</div>}
                      </td>
                      <td style={cell}>{g.players}</td>
                      <td style={cell}>
                        <input
                          type="number"
                          defaultValue={g.sort}
                          style={{ ...adminStyles.input, width: 70 }}
                          onBlur={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isInteger(v) && v !== g.sort) update(g.id, { sort: v });
                          }}
                        />
                      </td>
                      <td style={cell}>
                        <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                          <input type="checkbox" checked={g.enabled} onChange={(e) => update(g.id, { enabled: e.target.checked })} />
                          {g.enabled ? "включена" : "скрыта"}
                        </label>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
