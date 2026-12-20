"use client";

import { openCookieSettings } from "../../lib/consent";

/** Кнопка «Cookie Settings»: заново открывает окно выбора cookie. */
export default function CookieSettingsButton({ className }: { className?: string }) {
  return (
    <button type="button" className={className} onClick={openCookieSettings}>
      Cookie Settings
    </button>
  );
}
