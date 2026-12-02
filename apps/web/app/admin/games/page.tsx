"use client";

/**
 * Админка игр-свиданий: установленные игры, версии, включение на витрине и порядок.
 * Установка и обновление — загрузкой zip-пакета студии прямо здесь (docs/games.md).
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "../../../context/auth";
import { ApiError, apiFetch } from "../../../lib/api";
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

interface UploadStatus {
  id: string;
  name: string;
  size: number;
  state: "uploading" | "queued" | "unpacking" | "checking" | "uploading_s3" | "done" | "error";
  done: number;
  total: number;
  log: string[];
  error?: string;
  updatedAt: string;
}

const STATE_LABEL: Record<UploadStatus["state"], string> = {
  uploading: "Загрузка на сервер",
  queued: "В очереди",
  unpacking: "Распаковка",
  checking: "Проверка файлов",
  uploading_s3: "Заливка файлов игры",
  done: "Готово",
  error: "Ошибка",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Понятный текст ошибки: у ответов прокси (413, 502…) часто нет ни JSON, ни statusText. */
function describe(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 413) return "413: сервер не принимает такой большой запрос (лимит прокси перед сайтом)";
    if (err.status === 401 || err.status === 403) return `${err.status}: нет прав администратора или сессия истекла — войдите заново`;
    return `${err.status}: ${err.message || "ошибка сервера"}`;
  }
  return err instanceof Error ? err.message || "ошибка сети" : String(err);
}

/** Загрузка zip-пакета студии кусками и ожидание установки. */
function PackageUpload({ onInstalled }: { onInstalled: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [hidden, setHidden] = useState(false);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(0);
  const [status, setStatus] = useState<UploadStatus | null>(null);
  const [error, setError] = useState("");

  const run = async () => {
    if (!file) return;
    setBusy(true);
    setError("");
    setStatus(null);
    setSent(0);
    try {
      const { uploadId, chunkSize, parts } = await apiFetch<{ uploadId: string; chunkSize: number; parts: number }>(
        "/admin/games/upload",
        { method: "POST", body: JSON.stringify({ size: file.size, name: file.name }) },
      );
      // куски по ~1 МБ (лимит прокси перед сайтом), по несколько параллельно
      let next = 0;
      let bytes = 0;
      const sendPart = async (n: number) => {
        const blob = file.slice(n * chunkSize, Math.min(file.size, (n + 1) * chunkSize));
        for (let attempt = 1; ; attempt++) {
          try {
            await apiFetch(`/admin/games/upload/${uploadId}/${n}`, {
              method: "PUT",
              body: blob,
              headers: { "Content-Type": "application/octet-stream" },
            });
            break;
          } catch (err) {
            // 4xx (кроме 408/429) повторять бесполезно
            const status = err instanceof ApiError ? err.status : 0;
            if (attempt >= 4 || (status >= 400 && status < 500 && status !== 408 && status !== 429)) throw err;
            await sleep(1500 * attempt);
          }
        }
        bytes += blob.size;
        setSent(bytes);
      };
      const worker = async () => {
        while (next < parts) await sendPart(next++);
      };
      await Promise.all(Array.from({ length: Math.min(4, parts) }, worker));
      let st = await apiFetch<UploadStatus>(`/admin/games/upload/${uploadId}/finish`, {
        method: "POST",
        body: JSON.stringify({ disabled: hidden, force }),
      });
      setStatus(st);
      let misses = 0;
      while (st.state !== "done" && st.state !== "error") {
        await sleep(2000);
        try {
          st = await apiFetch<UploadStatus>(`/admin/games/upload/${uploadId}`);
          setStatus(st);
          misses = 0;
        } catch (err) {
          if (++misses >= 10) throw err;
        }
      }
      if (st.state === "done") {
        onInstalled();
        setFile(null);
        if (fileRef.current) fileRef.current.value = "";
      }
    } catch (err: any) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };

  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
  const mb = (n: number) => (n / 1048576).toFixed(1);

  return (
    <div style={{ border: "1px solid #252525", borderRadius: 10, padding: 14, margin: "12px 0 18px" }}>
      <div style={{ fontWeight: 700, color: "#fff", marginBottom: 8 }}>Установить или обновить игры</div>
      <p style={{ color: "#969696", fontSize: 12, lineHeight: 1.5, margin: "0 0 10px" }}>
        Загрузите zip-пакет из студии квестов как есть. Сервер проверит целостность каждого файла, зальёт игры и
        переключит их на новую версию; прежняя версия остаётся. Уже установленная версия не перезаливается.
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
        <input
          ref={fileRef}
          type="file"
          accept=".zip,application/zip"
          disabled={busy}
          onChange={(e) => setFile(e.target.files?.[0] || null)}
          style={{ color: "#ddd", fontSize: 12 }}
        />
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, color: "#ddd" }}>
          <input type="checkbox" checked={hidden} disabled={busy} onChange={(e) => setHidden(e.target.checked)} />
          новые игры пока не показывать на витрине
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, color: "#ddd" }}>
          <input type="checkbox" checked={force} disabled={busy} onChange={(e) => setForce(e.target.checked)} />
          перезалить файлы, даже если версия уже есть
        </label>
        <button style={adminStyles.button} disabled={!file || busy} onClick={run}>
          {busy ? "Идёт установка…" : "Загрузить и установить"}
        </button>
      </div>
      {file && busy && !status && (
        <div style={{ marginTop: 10, fontSize: 12, color: "#ddd" }}>
          Загрузка на сервер: {mb(sent)} из {mb(file.size)} МБ ({pct(sent, file.size)}%)
        </div>
      )}
      {status && (
        <div style={{ marginTop: 10, fontSize: 12, color: "#ddd" }}>
          <div style={{ color: status.state === "error" ? "#ff6b6b" : status.state === "done" ? "#5bd18b" : "#ddd" }}>
            {STATE_LABEL[status.state]}
            {status.total ? `: ${status.done} из ${status.total} (${pct(status.done, status.total)}%)` : ""}
          </div>
          {status.log.length > 0 && (
            <pre style={{ whiteSpace: "pre-wrap", background: "#111", padding: 10, borderRadius: 6, maxHeight: 260, overflow: "auto", marginTop: 6 }}>
              {status.log.join("\n")}
            </pre>
          )}
        </div>
      )}
      {error && <div style={{ ...adminStyles.error, marginTop: 10 }}>{error}</div>}
    </div>
  );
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
            Игры приходят zip-пакетом из студии квестов. Без Premium доступны только бесплатные главы.
          </p>
          <PackageUpload onInstalled={load} />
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
