"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "../../../context/auth";
import { admin, resizedMediaUrl, type ModerationItem, type ModerationKind, type ModerationStatus, type ModerationSummary } from "../../../lib/api";
import { adminStyles } from "../admin-styles";
import { AdminTabs } from "../AdminTabs";

const KINDS: { value: ModerationKind; label: string }[] = [
  { value: "character", label: "Персонажи" },
  { value: "image", label: "Фото" },
  { value: "video", label: "Видео" },
];
const STATUSES: { value: ModerationStatus; label: string }[] = [
  { value: "visible", label: "На сайте" },
  { value: "reported", label: "С жалобами" },
  { value: "hidden", label: "Скрытые" },
  { value: "deleted", label: "Удалённые" },
];
const LIMIT = 30;

const CSS = `
  .mod-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 14px; }
  .mod-pill { height: 32px; padding: 0 14px; border-radius: 8px; border: 1px solid #313131; background: #1a1a1a; color: #bbb; font-size: 13px; font-weight: 600; cursor: pointer; font-family: var(--font-main); }
  .mod-pill.on { border-color: #f95bad; color: #fff; background: rgba(249,91,173,0.12); }
  .mod-sep { width: 1px; height: 20px; background: #313131; }
  .mod-search { height: 32px; padding: 0 12px; border-radius: 8px; border: 1px solid #313131; background: #1e1e1e; color: #fff; font-size: 13px; outline: none; min-width: 200px; }
  .mod-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 14px; }
  .mod-card { border: 1px solid #313131; border-radius: 10px; background: #1a1a1a; overflow: hidden; display: flex; flex-direction: column; }
  .mod-card.sel { border-color: #f95bad; }
  .mod-media { position: relative; aspect-ratio: 4 / 5; background: #0d0d0d; display: flex; align-items: center; justify-content: center; color: #666; font-size: 12px; }
  .mod-media img, .mod-media video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .mod-check { position: absolute; top: 8px; left: 8px; z-index: 2; width: 20px; height: 20px; accent-color: #f95bad; cursor: pointer; }
  .mod-tags { position: absolute; top: 8px; right: 8px; z-index: 2; display: flex; flex-direction: column; gap: 4px; align-items: flex-end; }
  .mod-tag { font-size: 10px; font-weight: 700; padding: 3px 7px; border-radius: 6px; background: rgba(9,9,9,0.75); color: #fff; }
  .mod-tag.warn { background: #e36466; }
  .mod-body { padding: 10px; display: flex; flex-direction: column; gap: 6px; flex: 1; }
  .mod-title { color: #fff; font-size: 14px; font-weight: 700; }
  .mod-text { color: #969696; font-size: 11px; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; margin: 0; word-break: break-word; }
  .mod-meta { color: #6b6b6b; font-size: 11px; }
  .mod-actions { display: flex; gap: 6px; margin-top: auto; padding-top: 4px; }
  .mod-btn { flex: 1; border: none; height: 30px; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer; font-family: var(--font-main); padding: 0 10px; }
  .mod-btn:disabled { opacity: .5; cursor: default; }
  .mod-btn.hide { background: rgba(253,203,110,0.15); color: #fdcb6e; }
  .mod-btn.restore { background: rgba(193,240,170,0.15); color: #c1f0aa; }
  .mod-btn.delete { background: rgba(227,100,102,0.18); color: #e36466; }
  .mod-bulk .mod-btn { flex: 0 0 auto; }
  .mod-msg { border-radius: 8px; padding: 10px 14px; font-size: 13px; margin-bottom: 12px; background: rgba(193,240,170,0.12); color: #c1f0aa; }
  .mod-msg.err { background: rgba(227,100,102,0.15); color: #e36466; }
  .mod-pages { display: flex; justify-content: center; align-items: center; gap: 14px; margin-top: 20px; color: #888; font-size: 13px; }
`;

type Action = "hide" | "restore" | "delete";
const DONE: Record<Action, string> = { hide: "Скрыто", restore: "Возвращено на сайт", delete: "Удалено" };

/** Раздел модератора: скрыть персонажа/фото/видео от всех, затем вернуть или удалить. */
export default function AdminModerationPage() {
  const { user, loading } = useAuth();
  const allowed = user?.role === "admin" || user?.role === "moderator";
  const [kind, setKind] = useState<ModerationKind>("character");
  const [status, setStatus] = useState<ModerationStatus>("visible");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<ModerationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<ModerationSummary | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const load = useCallback(async () => {
    setFetching(true);
    try {
      const [list, sum] = await Promise.all([
        admin.getModerationItems({ kind, status, search: search || undefined, page, limit: LIMIT }),
        admin.getModerationSummary(),
      ]);
      setItems(list.items);
      setTotal(list.total);
      setSummary(sum);
      setSelected([]);
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Не удалось загрузить список", error: true });
    } finally {
      setFetching(false);
    }
  }, [kind, status, search, page]);

  useEffect(() => {
    if (!loading && allowed) load();
  }, [loading, allowed, load]);

  if (loading) return <div style={adminStyles.page}><p style={{ color: "#aaa" }}>Загрузка...</p></div>;
  if (!allowed) {
    return (
      <div style={adminStyles.page}>
        <div style={adminStyles.card}>
          <h1 style={adminStyles.title}>Доступ запрещён</h1>
          <p style={{ color: "#aaa" }}>Раздел доступен модераторам и администраторам.</p>
          <Link href="/" style={adminStyles.link}>На главную</Link>
        </div>
      </div>
    );
  }

  const act = async (action: Action, ids: string[]) => {
    let reason: string | undefined;
    if (action === "hide") {
      const answer = window.prompt(`Скрыть от всех пользователей (${ids.length})? Причина — необязательно:`, "");
      if (answer === null) return;
      reason = answer.trim() || undefined;
    } else if (action === "delete" && !window.confirm(
      kind === "character"
        ? `Удалить персонажей: ${ids.length}? Вернуть их из этого раздела будет нельзя.`
        : `Удалить навсегда: ${ids.length}? Файлы будут стёрты, вернуть их нельзя.`,
    )) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await admin.moderateContent(kind, { action, ids, reason });
      setMessage({ text: `${DONE[action]}: ${res.updated}` });
      await load();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Не получилось", error: true });
    } finally {
      setBusy(false);
    }
  };

  const pick = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };
  const actions: Action[] = status === "hidden" ? ["restore", "delete"] : status === "deleted" ? [] : ["hide"];
  const actionLabel: Record<Action, string> = { hide: "Скрыть", restore: "Вернуть", delete: "Удалить" };
  const pages = Math.max(1, Math.ceil(total / LIMIT));
  const itemHref = (it: ModerationItem) =>
    status === "visible" || status === "reported" ? (it.kind === "character" ? `/?character=${it.id}` : it.previewUrl) : it.kind === "character" ? null : it.previewUrl;

  return (
    <div style={adminStyles.page}>
      <style>{CSS}</style>
      <div style={adminStyles.containerWide}>
        <AdminTabs active="moderation" />
        <h1 style={adminStyles.title}>Модерация</h1>
        <p style={{ ...adminStyles.subtitle, fontSize: 12 }}>
          Скрытое не видит никто, включая автора. Из «Скрытых» его можно вернуть или удалить.
          {summary && ` Скрыто персонажей: ${summary.hiddenCharacters}, фото и видео: ${summary.hiddenMedia}. Открытых жалоб: ${summary.openReports}.`}
        </p>

        <div className="mod-bar">
          {KINDS.map((k) => (
            <button key={k.value} type="button" className={`mod-pill${kind === k.value ? " on" : ""}`} onClick={() => pick(setKind)(k.value)}>{k.label}</button>
          ))}
          <span className="mod-sep" />
          {STATUSES.map((s) => (
            <button key={s.value} type="button" className={`mod-pill${status === s.value ? " on" : ""}`} onClick={() => pick(setStatus)(s.value)}>{s.label}</button>
          ))}
          <form onSubmit={(e) => { e.preventDefault(); pick(setSearch)(searchInput.trim()); }}>
            <input className="mod-search" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder={kind === "character" ? "Имя персонажа, Enter" : "Персонаж, автор или промпт, Enter"} />
          </form>
        </div>

        {message && <div className={`mod-msg${message.error ? " err" : ""}`} role="status">{message.text}</div>}

        {actions.length > 0 && items.length > 0 && (
          <div className="mod-bar mod-bulk">
            <button type="button" className="mod-pill" onClick={() => setSelected(selected.length === items.length ? [] : items.map((i) => i.id))}>
              {selected.length === items.length ? "Снять выделение" : "Выделить все на странице"}
            </button>
            {selected.length > 0 && actions.map((a) => (
              <button key={a} type="button" className={`mod-btn ${a}`} disabled={busy} onClick={() => act(a, selected)}>
                {actionLabel[a]} выбранные ({selected.length})
              </button>
            ))}
          </div>
        )}

        {!fetching && items.length === 0 && <p style={{ color: "#888", fontSize: 13 }}>Здесь пусто.</p>}
        <div className="mod-grid">
          {items.map((it) => {
            const href = itemHref(it);
            const on = selected.includes(it.id);
            return (
              <div key={it.id} className={`mod-card${on ? " sel" : ""}`}>
                <div className="mod-media">
                  {!it.previewUrl ? "Файл удалён" : it.kind === "video"
                    ? <video src={it.previewUrl} muted loop playsInline controls preload="metadata" />
                    // eslint-disable-next-line @next/next/no-img-element
                    : <img src={resizedMediaUrl(it.previewUrl, { w: 400 }) ?? it.previewUrl} alt="" loading="lazy" />}
                  {actions.length > 0 && (
                    <input
                      type="checkbox" className="mod-check" checked={on} aria-label={`Выбрать: ${it.title}`}
                      onChange={() => setSelected((prev) => (on ? prev.filter((x) => x !== it.id) : [...prev, it.id]))}
                    />
                  )}
                  <div className="mod-tags">
                    {it.openReports > 0 && <span className="mod-tag warn">Жалоб: {it.openReports}</span>}
                    {it.nsfw && <span className="mod-tag">18+</span>}
                  </div>
                </div>
                <div className="mod-body">
                  <div className="mod-title">
                    {href ? <a href={href} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>{it.title}</a> : it.title}
                  </div>
                  {it.description && <p className="mod-text" title={it.description}>{it.description}</p>}
                  <div className="mod-meta">
                    {it.author ? `@${it.author}` : "Платформа"} · {new Date(it.createdAt).toLocaleDateString("ru-RU")}
                  </div>
                  {it.hiddenAt && (
                    <div className="mod-meta">
                      Скрыто {new Date(it.hiddenAt).toLocaleString("ru-RU")}{it.hiddenByName ? `, ${it.hiddenByName}` : ""}
                      {it.hiddenReason ? ` — ${it.hiddenReason}` : ""}
                    </div>
                  )}
                  {actions.length > 0 && (
                    <div className="mod-actions">
                      {actions.map((a) => (
                        <button key={a} type="button" className={`mod-btn ${a}`} disabled={busy} onClick={() => act(a, [it.id])}>{actionLabel[a]}</button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {pages > 1 && (
          <div className="mod-pages">
            <button type="button" className="mod-pill" disabled={page <= 1} onClick={() => setPage(page - 1)}>Назад</button>
            {page} из {pages}
            <button type="button" className="mod-pill" disabled={page >= pages} onClick={() => setPage(page + 1)}>Вперёд</button>
          </div>
        )}
      </div>
    </div>
  );
}
