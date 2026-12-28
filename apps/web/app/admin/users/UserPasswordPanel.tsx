"use client";

import React, { useState } from "react";
import { admin, type AdminUser } from "../../../lib/api";

/** Как при регистрации; окончательно пароль проверяет сервер. */
const MIN_PASSWORD_LENGTH = 6;

const s: Record<string, React.CSSProperties> = {
  wrap: { display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 },
  row: { display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" },
  text: { color: "#ccc", fontSize: 12 },
  hint: { color: "#848484", fontSize: 12, maxWidth: 640 },
  input: {
    background: "#1e1e1e",
    border: "1px solid #313131",
    borderRadius: 6,
    padding: "5px 10px",
    color: "#fff",
    fontSize: 12,
    outline: "none",
    width: 180,
  },
  btn: {
    background: "#f95bad",
    border: "none",
    borderRadius: 6,
    padding: "6px 12px",
    color: "#fff",
    fontSize: 12,
    cursor: "pointer",
  },
  error: { color: "#e36466", fontSize: 12 },
  success: { color: "#c1f0aa", fontSize: 12 },
};

/** Смена пароля пользователя администратором (карточка пользователя в админке). */
export function UserPasswordPanel({ user }: { user: Pick<AdminUser, "id" | "email" | "role"> }) {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  if (user.role === "admin") {
    return (
      <div style={{ ...s.hint, marginBottom: 12 }}>
        Пароль администратора здесь не меняется: он меняет его сам в профиле или через «Забыли пароль?».
      </div>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccess("");
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Пароль должен быть не короче ${MIN_PASSWORD_LENGTH} символов`);
      return;
    }
    if (password !== repeat) {
      setError("Пароли не совпадают");
      return;
    }
    if (!confirm(`Задать новый пароль для ${user.email}? Старый пароль перестанет работать, пользователь выйдет на всех устройствах.`)) return;
    setSaving(true);
    try {
      const { emailVerified } = await admin.setUserPassword(user.id, password);
      setPassword("");
      setRepeat("");
      setVisible(false);
      setSuccess(
        emailVerified
          ? "Пароль изменён"
          : "Пароль изменён, но почта не подтверждена: войти получится только после подтверждения",
      );
    } catch (err: any) {
      setError(err.message || "Не удалось изменить пароль");
    } finally {
      setSaving(false);
    }
  };

  const type = visible ? "text" : "password";

  return (
    <form onSubmit={submit} style={s.wrap}>
      <div style={s.row}>
        <span style={s.text}>Новый пароль:</span>
        <input
          style={s.input}
          type={type}
          autoComplete="new-password"
          placeholder={`Не короче ${MIN_PASSWORD_LENGTH} символов`}
          aria-label="Новый пароль"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <input
          style={s.input}
          type={type}
          autoComplete="new-password"
          placeholder="Повторите пароль"
          aria-label="Повторите пароль"
          value={repeat}
          onChange={(e) => setRepeat(e.target.value)}
        />
        <label style={{ ...s.hint, display: "flex", gap: 4, alignItems: "center" }}>
          <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} />
          показать
        </label>
        <button type="submit" style={s.btn} disabled={saving}>
          {saving ? "..." : "Сменить пароль"}
        </button>
      </div>
      <span style={s.hint}>
        Пользователь сразу выйдет на всех устройствах. Письмо ему не придёт — сообщите новый пароль сами.
      </span>
      {error && <span role="alert" style={s.error}>{error}</span>}
      {success && <span role="status" style={s.success}>{success}</span>}
    </form>
  );
}
