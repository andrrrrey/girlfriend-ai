"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { apiFetch } from "../../../lib/api";
import { adminStyles } from "../../admin/admin-styles";
import { ChecklistView } from "../../admin/qa-checklist/ChecklistView";

/**
 * Чек-лист тестирования для тестеров по отдельной ссылке `/qa/<ключ>`,
 * без входа в аккаунт. Ключ проверяет API (`GET /qa/checklist/:key`);
 * ссылку создают и меняют в админке на /admin/qa-checklist.
 */
export default function QaChecklistSharedPage() {
  const params = useParams<{ key: string }>();
  const key = params?.key || "";
  const [state, setState] = useState<"checking" | "ok" | "denied" | "error">("checking");

  useEffect(() => {
    let alive = true;
    apiFetch(`/qa/checklist/${encodeURIComponent(key)}`)
      .then(() => alive && setState("ok"))
      .catch((e: any) => {
        if (!alive) return;
        const status = e?.status ?? e?.statusCode;
        setState(status && status !== 401 && status !== 403 ? "error" : "denied");
      });
    return () => {
      alive = false;
    };
  }, [key]);

  if (state === "ok") {
    return (
      <div style={adminStyles.page}>
        <div style={adminStyles.container}>
          <ChecklistView />
        </div>
      </div>
    );
  }

  const text =
    state === "checking"
      ? "Проверяем ссылку..."
      : state === "denied"
        ? "Ссылка недействительна или доступ по ней выключен. Попросите новую ссылку у администратора."
        : "Не удалось проверить ссылку. Обновите страницу.";

  return (
    <div style={adminStyles.page}>
      <div style={adminStyles.card}>
        <h1 style={adminStyles.title}>Чек-лист тестирования</h1>
        <p style={{ color: "#aaa", fontSize: 13 }}>{text}</p>
      </div>
    </div>
  );
}
