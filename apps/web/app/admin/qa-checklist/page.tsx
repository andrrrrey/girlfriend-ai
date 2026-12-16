"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "../../../context/auth";
import { adminStyles } from "../admin-styles";
import { AdminTabs } from "../AdminTabs";
import {
  CHECKLIST,
  CHECKLIST_VERSION,
  PREPARATION,
  TOTAL_ITEMS,
  type CheckItem,
} from "./checklist-data";

/**
 * Чек-лист ручного тестирования для тестеров. Доступен только админам.
 * Отметки хранятся в localStorage браузера тестера; итог копируется
 * кнопкой «Скопировать отчёт» в виде Markdown.
 */

type Status = "ok" | "bug" | "skip";
type Mark = { status?: Status; note?: string };
type Marks = Record<string, Mark>;
type Filter = "all" | "todo" | "bug";

const STORAGE_KEY = `qa-checklist:${CHECKLIST_VERSION}`;

const WHO_LABEL: Record<NonNullable<CheckItem["who"]>, string> = {
  guest: "гость",
  free: "Free",
  premium: "Premium",
  minor: "младше 18",
  admin: "админ",
};

const STATUS_META: Record<Status, { label: string; color: string; bg: string }> = {
  ok: { label: "ОК", color: "#c1f0aa", bg: "rgba(193,240,170,0.15)" },
  bug: { label: "Баг", color: "#ff6b6b", bg: "rgba(255,107,107,0.15)" },
  skip: { label: "Пропуск", color: "#969696", bg: "rgba(150,150,150,0.15)" },
};

const s: Record<string, React.CSSProperties> = {
  head: { display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap", alignItems: "flex-start", marginBottom: 16 },
  meta: { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" },
  progressWrap: { height: 6, background: "#1e1e1e", borderRadius: 3, overflow: "hidden", margin: "12px 0 6px" },
  stats: { display: "flex", gap: 14, fontSize: 12, color: "#969696", flexWrap: "wrap" },
  prep: { background: "#161616", border: "1px solid #252525", borderRadius: 8, padding: "12px 16px", margin: "16px 0", fontSize: 12, color: "#bdbdbd", lineHeight: 1.6 },
  section: { marginTop: 20, border: "1px solid #252525", borderRadius: 8, overflow: "hidden" },
  sectionHead: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "12px 16px", background: "#161616", cursor: "pointer", userSelect: "none" },
  sectionTitle: { color: "#fff", fontSize: 14, fontWeight: 700, margin: 0 },
  sectionNote: { color: "#848484", fontSize: 11, padding: "8px 16px 0" },
  item: { display: "flex", gap: 16, padding: "12px 16px", borderTop: "1px solid #1f1f1f", alignItems: "flex-start", flexWrap: "wrap" },
  itemText: { flex: "1 1 420px", minWidth: 0, fontSize: 12, lineHeight: 1.55 },
  doText: { color: "#fff" },
  expText: { color: "#9ad48a", marginTop: 4 },
  who: { display: "inline-block", fontSize: 10, color: "#f95bad", border: "1px solid rgba(249,91,173,0.4)", borderRadius: 10, padding: "0 7px", marginRight: 6, verticalAlign: 1 },
  btns: { display: "flex", gap: 6, flexShrink: 0 },
  statusBtn: { border: "1px solid #313131", background: "#121212", color: "#969696", borderRadius: 4, padding: "5px 10px", fontSize: 11, cursor: "pointer", fontFamily: "var(--font-main)", minWidth: 58 },
  note: { width: "100%", marginTop: 8, minHeight: 54, resize: "vertical" as const },
  pill: { borderRadius: 12, padding: "2px 10px", fontSize: 11 },
};

function loadMarks(): Marks {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Marks) : {};
  } catch {
    return {};
  }
}

function buildReport(marks: Marks, tester: string, env: string): string {
  const date = new Date().toLocaleString("ru-RU");
  const counts = { ok: 0, bug: 0, skip: 0 };
  for (const m of Object.values(marks)) if (m.status) counts[m.status]++;
  const done = counts.ok + counts.bug + counts.skip;
  const lines: string[] = [
    `# Отчёт о тестировании (чек-лист ${CHECKLIST_VERSION})`,
    "",
    `- Тестер: ${tester || "—"}`,
    `- Окружение / устройство: ${env || "—"}`,
    `- Дата: ${date}`,
    `- Пройдено: ${done} из ${TOTAL_ITEMS} · ОК: ${counts.ok} · Баги: ${counts.bug} · Пропущено: ${counts.skip}`,
    "",
  ];
  const bugs: string[] = [];
  for (const sec of CHECKLIST) {
    for (const it of sec.items) {
      const m = marks[it.id];
      if (m?.status === "bug") bugs.push(`- **${sec.title} — ${it.do}**\n  - Ожидалось: ${it.expect}\n  - Комментарий: ${m.note?.trim() || "—"}`);
    }
  }
  lines.push("## Баги", "", bugs.length ? bugs.join("\n") : "Нет", "");
  lines.push("## Все пункты", "");
  for (const sec of CHECKLIST) {
    lines.push(`### ${sec.title}`);
    for (const it of sec.items) {
      const m = marks[it.id];
      const st = m?.status ? STATUS_META[m.status].label : "не проверено";
      const note = m?.note?.trim() ? ` — ${m.note.trim()}` : "";
      lines.push(`- [${m?.status === "ok" ? "x" : " "}] ${it.do} — **${st}**${note}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

export default function QaChecklistPage() {
  const { user, loading } = useAuth();
  const [marks, setMarks] = useState<Marks>({});
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [tester, setTester] = useState("");
  const [env, setEnv] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setMarks(loadMarks());
    setTester(localStorage.getItem("qa-checklist:tester") || "");
    setEnv(localStorage.getItem("qa-checklist:env") || "");
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(marks));
    localStorage.setItem("qa-checklist:tester", tester);
    localStorage.setItem("qa-checklist:env", env);
  }, [marks, tester, env, loaded]);

  const counts = useMemo(() => {
    const c = { ok: 0, bug: 0, skip: 0 };
    for (const m of Object.values(marks)) if (m.status) c[m.status]++;
    return c;
  }, [marks]);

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

  const done = counts.ok + counts.bug + counts.skip;
  const pct = Math.round((done / TOTAL_ITEMS) * 100);

  const setStatus = (id: string, status: Status) =>
    setMarks((prev) => {
      const cur = prev[id] || {};
      return { ...prev, [id]: { ...cur, status: cur.status === status ? undefined : status } };
    });

  const setNote = (id: string, note: string) =>
    setMarks((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), note } }));

  const visible = (it: CheckItem) => {
    const st = marks[it.id]?.status;
    if (filter === "todo") return !st;
    if (filter === "bug") return st === "bug";
    return true;
  };

  const copyReport = async () => {
    const text = buildReport(marks, tester, env);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const resetAll = () => {
    if (!confirm("Сбросить все отметки и комментарии в этом браузере?")) return;
    setMarks({});
  };

  const filterBtn = (f: Filter, label: string) => (
    <button
      key={f}
      onClick={() => setFilter(f)}
      style={filter === f ? { ...adminStyles.btnSmall, color: "#fff", borderColor: "#f95bad" } : adminStyles.btnSmall}
    >
      {label}
    </button>
  );

  return (
    <div style={adminStyles.page}>
      <div style={adminStyles.container}>
        <AdminTabs active="qa-checklist" />
        <div style={adminStyles.card}>
          <div style={s.head}>
            <div>
              <h2 style={adminStyles.title}>Чек-лист тестирования</h2>
              <p style={{ ...adminStyles.subtitle, marginBottom: 0, fontSize: 12 }}>
                Путь пользователя от первого захода до оплаты. Отметки сохраняются в этом браузере; итог — кнопкой «Скопировать отчёт».
              </p>
            </div>
            <div style={s.meta}>
              <button onClick={copyReport} style={adminStyles.button}>
                {copied ? "Скопировано" : "Скопировать отчёт"}
              </button>
              <button onClick={() => window.print()} style={adminStyles.btnSecondary}>Печать</button>
              <button onClick={resetAll} style={adminStyles.btnSecondary}>Сбросить</button>
            </div>
          </div>

          <div style={{ ...adminStyles.row, flexWrap: "wrap" }}>
            <div style={{ flex: "1 1 220px" }}>
              <label style={adminStyles.label}>Тестер</label>
              <input style={adminStyles.input} value={tester} onChange={(e) => setTester(e.target.value)} placeholder="Имя" />
            </div>
            <div style={{ flex: "2 1 320px" }}>
              <label style={adminStyles.label}>Окружение и устройство</label>
              <input style={adminStyles.input} value={env} onChange={(e) => setEnv(e.target.value)} placeholder="напр. прод, iPhone 13 / Safari, язык RU" />
            </div>
          </div>

          <div style={s.progressWrap}>
            <div style={{ width: `${pct}%`, height: "100%", background: "linear-gradient(to right, #f95bad, #ff0084)", transition: "width .2s" }} />
          </div>
          <div style={s.stats}>
            <span>Пройдено {done} из {TOTAL_ITEMS} ({pct}%)</span>
            <span style={{ color: STATUS_META.ok.color }}>ОК: {counts.ok}</span>
            <span style={{ color: STATUS_META.bug.color }}>Баги: {counts.bug}</span>
            <span>Пропущено: {counts.skip}</span>
          </div>

          <details style={s.prep}>
            <summary style={{ cursor: "pointer", color: "#fff", fontWeight: 600 }}>Перед началом: что подготовить</summary>
            <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
              {PREPARATION.map((p) => <li key={p}>{p}</li>)}
            </ul>
          </details>

          <div style={{ ...s.meta, marginTop: 8 }}>
            {filterBtn("all", "Все пункты")}
            {filterBtn("todo", `Не проверено (${TOTAL_ITEMS - done})`)}
            {filterBtn("bug", `Только баги (${counts.bug})`)}
          </div>

          {CHECKLIST.map((sec) => {
            const items = sec.items.filter(visible);
            if (!items.length) return null;
            const secDone = sec.items.filter((it) => marks[it.id]?.status).length;
            const secBugs = sec.items.filter((it) => marks[it.id]?.status === "bug").length;
            const isCollapsed = !!collapsed[sec.id];
            return (
              <div key={sec.id} style={s.section}>
                <div style={s.sectionHead} onClick={() => setCollapsed((c) => ({ ...c, [sec.id]: !c[sec.id] }))}>
                  <h3 style={s.sectionTitle}>
                    <span style={{ color: "#848484", marginRight: 8 }}>{isCollapsed ? "▸" : "▾"}</span>
                    {sec.title}
                  </h3>
                  <div style={s.meta}>
                    {secBugs > 0 && <span style={{ ...s.pill, color: STATUS_META.bug.color, background: STATUS_META.bug.bg }}>баги: {secBugs}</span>}
                    <span style={{ ...s.pill, color: secDone === sec.items.length ? STATUS_META.ok.color : "#969696", background: "#1e1e1e" }}>
                      {secDone}/{sec.items.length}
                    </span>
                  </div>
                </div>
                {!isCollapsed && (
                  <>
                    {sec.note && <div style={s.sectionNote}>{sec.note}</div>}
                    {items.map((it) => {
                      const m = marks[it.id] || {};
                      return (
                        <div key={it.id} style={{ ...s.item, background: m.status ? STATUS_META[m.status].bg.replace("0.15", "0.05") : undefined }}>
                          <div style={s.itemText}>
                            <div style={s.doText}>
                              {it.who && <span style={s.who}>{WHO_LABEL[it.who]}</span>}
                              {it.do}
                            </div>
                            <div style={s.expText}>→ {it.expect}</div>
                          </div>
                          <div style={s.btns}>
                            {(Object.keys(STATUS_META) as Status[]).map((st) => {
                              const active = m.status === st;
                              return (
                                <button
                                  key={st}
                                  onClick={() => setStatus(it.id, st)}
                                  style={active ? { ...s.statusBtn, color: STATUS_META[st].color, background: STATUS_META[st].bg, borderColor: STATUS_META[st].color } : s.statusBtn}
                                >
                                  {STATUS_META[st].label}
                                </button>
                              );
                            })}
                          </div>
                          {(m.status === "bug" || m.status === "skip" || m.note) && (
                            <textarea
                              style={{ ...adminStyles.input, ...s.note }}
                              value={m.note || ""}
                              onChange={(e) => setNote(it.id, e.target.value)}
                              placeholder={m.status === "bug" ? "Что не так: шаги, что получилось, ссылка на скриншот/видео" : "Комментарий"}
                            />
                          )}
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
