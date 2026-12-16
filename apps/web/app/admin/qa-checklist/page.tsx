"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "../../../context/auth";
import { admin } from "../../../lib/api";
import { adminStyles } from "../admin-styles";
import { AdminTabs } from "../AdminTabs";
import { ChecklistView } from "./ChecklistView";

/** Ключ отдельной ссылки для тестеров. Совпадает с QA_CHECKLIST_KEY_SETTING в apps/api/src/qa. */
const KEY_SETTING = "QA_CHECKLIST_KEY";

function newKey(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Блок «Ссылка для тестеров»: создать, сменить, выключить, скопировать. */
function ShareLinkBlock() {
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    admin
      .getSettings()
      .then((rows) => setKey(rows.find((r) => r.key === KEY_SETTING)?.value?.trim() || ""))
      .catch(() => setError("Не удалось загрузить настройки"));
  }, []);

  const save = async (value: string, confirmText?: string) => {
    if (confirmText && !confirm(confirmText)) return;
    setBusy(true);
    setError("");
    try {
      await admin.upsertSettings({ [KEY_SETTING]: value });
      setKey(value);
    } catch (e: any) {
      setError(e?.message || "Не удалось сохранить");
    } finally {
      setBusy(false);
    }
  };

  const url = key ? `${window.location.origin}/qa/${key}` : "";

  const copy = async () => {
    await navigator.clipboard.writeText(url).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div style={{ ...adminStyles.card, marginBottom: 16 }}>
      <h2 style={{ ...adminStyles.title, fontSize: 15 }}>Ссылка для тестеров</h2>
      <p style={{ ...adminStyles.subtitle, fontSize: 12, marginBottom: 12 }}>
        По ссылке чек-лист открывается без входа и без админки. Отправляйте её только тестерам. «Сменить ссылку» —
        старая перестанет работать; «Выключить» — доступ по ссылке закрыт.
      </p>
      {key === null ? (
        <p style={{ color: "#aaa", fontSize: 12 }}>{error || "Загрузка..."}</p>
      ) : key ? (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input style={{ ...adminStyles.input, flex: "1 1 360px" }} value={url} readOnly onFocus={(e) => e.target.select()} />
            <button style={adminStyles.button} onClick={copy}>{copied ? "Скопировано" : "Копировать"}</button>
          </div>
          <div style={adminStyles.btnRow}>
            <button style={adminStyles.btnSecondary} disabled={busy} onClick={() => save(newKey(), "Сменить ссылку? Старая перестанет работать.")}>
              Сменить ссылку
            </button>
            <button style={adminStyles.btnSecondary} disabled={busy} onClick={() => save("", "Выключить доступ по ссылке?")}>
              Выключить
            </button>
          </div>
        </>
      ) : (
        <button style={adminStyles.button} disabled={busy} onClick={() => save(newKey())}>
          Создать ссылку
        </button>
      )}
      {error && key !== null && <p style={{ color: "#ff6b6b", fontSize: 12, marginTop: 8 }}>{error}</p>}
    </div>
  );
}

export default function QaChecklistAdminPage() {
  const { user, loading } = useAuth();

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
      <div style={adminStyles.container}>
        <AdminTabs active="qa-checklist" />
        <ChecklistView top={<ShareLinkBlock />} />
      </div>
    </div>
  );
}
