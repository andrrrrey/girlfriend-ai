"use client";

/**
 * Админка: заявления «Withdraw from contract» (/legal/withdraw). Возврат денег
 * делается в разделе «Платежи»; здесь — учёт заявления, статус и заметка.
 * Срок возврата по закону — 14 дней с получения заявления.
 */

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "../../../context/auth";
import { legal, type AdminWithdrawal } from "../../../lib/api";
import { adminStyles } from "../admin-styles";
import { AdminTabs } from "../AdminTabs";

const STATUSES: { id: string; label: string }[] = [
  { id: "received", label: "Получено" },
  { id: "processing", label: "В работе" },
  { id: "completed", label: "Выполнено" },
  { id: "rejected", label: "Отклонено" },
];

const DAY = 24 * 60 * 60 * 1000;

export default function AdminWithdrawalsPage() {
  const { user, loading } = useAuth();
  const [items, setItems] = useState<AdminWithdrawal[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const isAdmin = user?.role === "admin";

  const load = useCallback(async () => {
    try {
      const res = await legal.adminListWithdrawals({ status: status || undefined });
      setItems(res.items);
      setTotal(res.total);
    } catch (err: any) {
      setError(err.message);
    }
  }, [status]);

  useEffect(() => {
    if (!loading && isAdmin) void load();
  }, [loading, isAdmin, load]);

  const update = async (w: AdminWithdrawal, nextStatus: string) => {
    try {
      await legal.adminUpdateWithdrawal(w.id, { status: nextStatus, adminNote: notes[w.id] ?? w.adminNote ?? undefined });
      await load();
    } catch (err: any) {
      setError(err.message);
    }
  };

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

  return (
    <div style={adminStyles.page}>
      <div style={adminStyles.containerWide}>
        <AdminTabs active="withdrawals" />
        {error && <div style={{ ...adminStyles.card, ...adminStyles.error, marginBottom: 20 }}>{error}</div>}
        <div style={adminStyles.card}>
          <div style={adminStyles.headerRow}>
            <h1 style={adminStyles.title}>Отказы от договора ({total})</h1>
            <select style={{ ...adminStyles.input, maxWidth: 200 }} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Все статусы</option>
              {STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </div>
          <p style={{ color: "#969696", fontSize: 13, marginTop: 0 }}>
            Заявления с /legal/withdraw. Возврат — в разделе «Платежи», не позднее 14 дней с даты получения
            (с учётом суммы за уже оказанную по просьбе клиента услугу). Клиенту уже ушло подтверждение на email.
          </p>
          {items.length === 0 && <p style={{ color: "#aaa" }}>Заявлений нет.</p>}
          {items.map((w) => {
            const received = new Date(w.receivedAt);
            const deadline = new Date(received.getTime() + 14 * DAY);
            const overdue = w.status !== "completed" && w.status !== "rejected" && Date.now() > deadline.getTime();
            return (
              <div key={w.id} style={{ border: "1px solid #313131", borderRadius: 8, padding: 14, marginTop: 12 }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 12, justifyContent: "space-between" }}>
                  <b>{w.caseRef}</b>
                  <span style={{ color: overdue ? "#e36466" : "#969696", fontSize: 13 }}>
                    Получено {received.toLocaleString("ru-RU")} · вернуть до {deadline.toLocaleDateString("ru-RU")}
                    {overdue ? " · ПРОСРОЧЕНО" : ""}
                  </span>
                </div>
                <div style={{ fontSize: 13, marginTop: 8, lineHeight: 1.6 }}>
                  <div>Имя: {w.name} · Email: {w.email}{w.user ? ` · аккаунт: ${w.user.email}` : " · без входа"}</div>
                  <div>Договор: {w.contractRef}</div>
                  {w.payment && (
                    <div>
                      Платёж: {w.payment.productTitle} · {(w.payment.amountMinor / 100).toFixed(2)} {w.payment.currency} ·{" "}
                      {w.payment.provider} · {w.payment.status} · id {w.payment.id}
                    </div>
                  )}
                  <div style={{ whiteSpace: "pre-line", color: "#d0d0d0", marginTop: 6 }}>Заявление: {w.statement}</div>
                </div>
                <textarea
                  style={{ ...adminStyles.input, width: "100%", minHeight: 60, marginTop: 10 }}
                  placeholder="Заметка (сумма возврата, расчёт за оказанную услугу и т.п.)"
                  value={notes[w.id] ?? w.adminNote ?? ""}
                  onChange={(e) => setNotes((n) => ({ ...n, [w.id]: e.target.value }))}
                />
                <div style={{ ...adminStyles.btnRow, marginTop: 8 }}>
                  {STATUSES.map((s) => (
                    <button
                      key={s.id}
                      style={w.status === s.id ? adminStyles.button : adminStyles.btnSecondary}
                      onClick={() => void update(w, s.id)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
