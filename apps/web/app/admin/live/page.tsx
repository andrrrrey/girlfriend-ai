"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "../../../context/auth";
import { admin, type Character } from "../../../lib/api";
import { adminLive, type LiveCheckResult, type LiveSettings } from "../../../lib/live";
import { adminStyles } from "../admin-styles";
import { AdminTabs } from "../AdminTabs";

const CHECK_ERRORS: Record<string, string> = {
  not_configured: "Сначала сохраните адрес relay-kit.",
  unauthorized: "relay-kit отвечает, но токен не подходит.",
  http: "По этому адресу отвечает не relay-kit или в нём ошибка.",
  invalid: "По этому адресу отвечает не relay-kit.",
  network: "Не удалось соединиться: адрес неверный, программа не запущена или порт закрыт.",
};

function describeCheck(result: LiveCheckResult): string {
  if (!result.ok) return CHECK_ERRORS[result.reason] ?? "Проверка не удалась.";
  if (result.live) return "Связь есть, поток идёт.";
  if (result.paths.length) return `Связь есть, но идёт другой поток: ${result.paths.join(", ")}. Проверьте имя потока.`;
  return "Связь есть, поток сейчас не идёт.";
}

/** Настройки прямого эфира (/live). Применяются сразу, без перезапуска сервера. */
export default function AdminLivePage() {
  const { user, loading } = useAuth();
  const [form, setForm] = useState<LiveSettings | null>(null);
  const [token, setToken] = useState("");
  const [characters, setCharacters] = useState<Character[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [check, setCheck] = useState<LiveCheckResult | null>(null);
  const isAdmin = user?.role === "admin";

  useEffect(() => {
    if (!isAdmin) return;
    Promise.all([adminLive.get(), admin.getCharacters()])
      .then(([settings, list]) => {
        setForm(settings);
        setCharacters(list);
      })
      .catch((err: Error) => setError(err.message));
  }, [isAdmin]);

  if (loading) return <div style={adminStyles.page}><p style={{ color: "#aaa" }}>Загрузка...</p></div>;
  if (!isAdmin) {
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

  const set = (patch: Partial<LiveSettings>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setSaved(false);
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setSaved(false);
    setCheck(null);
    try {
      await action();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    void run(async () => {
      setForm(await adminLive.save(form, token));
      setToken("");
      setSaved(true);
    });
  };

  return (
    <div style={adminStyles.page}>
      <div style={adminStyles.container}>
        <AdminTabs active="live" />
        {error && <div style={adminStyles.error} role="alert">{error}</div>}
        {form && (
          <form style={{ ...adminStyles.card, maxWidth: 720 }} onSubmit={save}>
            <h2 style={adminStyles.title}>Прямой эфир</h2>
            <p style={{ ...adminStyles.subtitle, fontSize: 12, lineHeight: 1.5 }}>
              Видео и связь с персонажем даёт отдельная программа relay-kit. Пока эфир выключен, раздела на сайте не видно.
              Изменения применяются в течение нескольких секунд.
            </p>

            <label style={{ ...adminStyles.field, display: "flex", alignItems: "center", gap: 8, color: "#fff", fontSize: 13 }}>
              <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
              Показывать раздел «Эфир» на сайте
            </label>

            <Field label="Персонаж, который ведёт эфир">
              <select
                style={adminStyles.input}
                value={form.characterId ?? ""}
                onChange={(e) => set({ characterId: e.target.value || null })}
              >
                <option value="">Не выбран</option>
                {characters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>

            <Field label="Ссылка на видео" hint="Адрес потока FLV для компьютеров и Android.">
              <input
                style={adminStyles.input}
                value={form.flvUrl}
                placeholder="https://video.example.com/live/unity.flv"
                onChange={(e) => set({ flvUrl: e.target.value })}
              />
            </Field>

            <Field label="Ссылка на видео для iPhone" hint="Адрес потока HLS. Без него эфир не откроется на iPhone.">
              <input
                style={adminStyles.input}
                value={form.hlsUrl}
                placeholder="https://video.example.com/live/unity/index.m3u8"
                onChange={(e) => set({ hlsUrl: e.target.value })}
              />
            </Field>

            <Field label="Адрес relay-kit" hint="По нему сайт узнаёт, идёт ли эфир, и передаёт сообщения чата персонажу.">
              <input
                style={adminStyles.input}
                value={form.relayBaseUrl}
                placeholder="http://10.0.0.5:3100"
                onChange={(e) => set({ relayBaseUrl: e.target.value })}
              />
            </Field>

            <Field
              label="Токен relay-kit"
              hint={
                form.relayTokenUnreadable
                  ? "Сохранённый токен не читается: на сервере сменился ключ шифрования. Введите его заново."
                  : "Пароль из настройки INTERNAL_API_TOKEN в relay-kit. Хранится зашифрованным."
              }
            >
              <input
                style={adminStyles.input}
                type="password"
                autoComplete="new-password"
                value={token}
                placeholder={form.relayTokenConfigured ? "Сохранён. Введите новый, чтобы заменить" : "Не задан"}
                onChange={(e) => {
                  setToken(e.target.value);
                  setSaved(false);
                }}
              />
            </Field>

            <Field label="Имя потока" hint="Меняйте, только если в OBS задано другое.">
              <input style={adminStyles.input} value={form.streamPath} onChange={(e) => set({ streamPath: e.target.value })} />
            </Field>

            {saved && <div style={adminStyles.success} role="status">Сохранено</div>}
            {check && (
              <div style={check.ok ? adminStyles.success : adminStyles.error} role="status">{describeCheck(check)}</div>
            )}
            <div style={adminStyles.btnRow}>
              <button style={adminStyles.button} disabled={busy}>Сохранить</button>
              <button
                type="button"
                style={adminStyles.btnSecondary}
                disabled={busy}
                title="Проверяются сохранённые настройки"
                onClick={() => void run(async () => setCheck(await adminLive.check()))}
              >
                Проверить связь
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label style={{ ...adminStyles.field, display: "block" }}>
      <span style={{ ...adminStyles.label, fontSize: 12 }}>{label}</span>
      {children}
      {hint && <span style={{ display: "block", marginTop: 5, color: "#848484", fontSize: 11 }}>{hint}</span>}
    </label>
  );
}
