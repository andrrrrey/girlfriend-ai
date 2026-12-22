"use client";

import React from "react";
import { useAuth } from "../../context/auth";
import { adminStyles } from "./admin-styles";

export type AdminTab =
  | "settings"
  | "characters"
  | "users"
  | "reports"
  | "moderation"
  | "withdrawals"
  | "gen-settings"
  | "generations"
  | "costs"
  | "finance"
  | "billing"
  | "payments"
  | "media-cache"
  | "proactive"
  | "blog"
  | "games"
  | "live"
  | "voices"
  | "engagement"
  | "autogen"
  | "autochat"
  | "gentest"
  | "qa-checklist";

const TABS: { id: AdminTab; label: string; href: string }[] = [
  { id: "settings", label: "Настройки", href: "/admin" },
  { id: "characters", label: "Персонажи", href: "/admin/characters" },
  { id: "autogen", label: "Автогенерация", href: "/admin/autogen" },
  { id: "autochat", label: "Автопереписка", href: "/admin/autochat" },
  { id: "users", label: "Пользователи", href: "/admin/users" },
  { id: "moderation", label: "Модерация", href: "/admin/moderation" },
  { id: "reports", label: "Жалобы", href: "/admin/reports" },
  { id: "withdrawals", label: "Отказы от договора", href: "/admin/withdrawals" },
  { id: "gen-settings", label: "Настройки генераций", href: "/admin/character-options" },
  { id: "generations", label: "Генерации", href: "/admin/generations" },
  { id: "costs", label: "Расходы", href: "/admin/costs" },
  { id: "finance", label: "Финмодель", href: "/admin/finance" },
  { id: "billing", label: "Биллинг", href: "/admin/billing" },
  { id: "payments", label: "Платежи", href: "/admin/payments" },
  { id: "media-cache", label: "Кэш", href: "/admin/media-cache" },
  { id: "proactive", label: "Пишет первой", href: "/admin/proactive" },
  { id: "blog", label: "Записи блога", href: "/admin/blog" },
  { id: "games", label: "Игры", href: "/admin/games" },
  { id: "live", label: "Прямой эфир", href: "/admin/live" },
  { id: "voices", label: "Голоса", href: "/admin/voices" },
  { id: "engagement", label: "Вовлечённость", href: "/admin/engagement" },
  { id: "gentest", label: "Тест генераций", href: "/admin/gentest" },
  { id: "qa-checklist", label: "Чек-лист QA", href: "/admin/qa-checklist" },
];

/**
 * Общий верхний навигатор админ-панели.
 * `active` подсвечивает текущий раздел. Для пяти страниц опций генерации
 * (character/appearance/pose/scene/camera) используется active="gen-settings".
 */
export function AdminTabs({ active }: { active: AdminTab }) {
  const { user } = useAuth();
  // Модератору доступен только его раздел — остальные API отвечают ему 403.
  const tabs = user?.role === "moderator" ? TABS.filter((t) => t.id === "moderation") : TABS;
  return (
    <div style={adminStyles.tabs}>
      {tabs.map((t) => (
        <a
          key={t.id}
          href={t.href}
          style={t.id === active ? { ...adminStyles.tab, ...adminStyles.tabActive } : adminStyles.tab}
        >
          {t.label}
        </a>
      ))}
    </div>
  );
}
