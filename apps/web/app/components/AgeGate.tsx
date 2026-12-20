"use client";

/**
 * @file AgeGate.tsx
 * @description Окно «Adults only — 18+» (Internal Review, Part V, п. 1).
 *
 * Текущая проверка возраста — самодекларация (не «верификация»). Пока посетитель не
 * подтвердил возраст, контент под окном размыт, чтобы не показывать закрытые превью.
 * Вошедшие пользователи уже подтвердили возраст при регистрации — им окно не нужно.
 * Юридические страницы и ссылки из писем доступны без подтверждения.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "../../context/auth";

const STORAGE_KEY = "vf_age_declaration";
const DECLARATION_VERSION = "2026-12-17";
const EXEMPT_PREFIXES = ["/legal", "/verify-email", "/reset-password", "/forgot-password", "/qa"];

function hasDeclared(): boolean {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return !!raw && (JSON.parse(raw) as { version?: string }).version === DECLARATION_VERSION;
  } catch {
    return false;
  }
}

export default function AgeGate() {
  const pathname = usePathname();
  const { user, loading } = useAuth();
  const [declared, setDeclared] = useState(true); // до гидрации окно не показываем
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    setDeclared(hasDeclared());
  }, []);

  const exempt = EXEMPT_PREFIXES.some((p) => pathname.startsWith(p));
  const open = !declared && !exempt && !loading && !user;

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open) return null;

  const accept = () => {
    if (!checked) return;
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ version: DECLARATION_VERSION, declaredAt: new Date().toISOString() }),
      );
    } catch {
      /* приватный режим: подтверждение до перезагрузки */
    }
    setDeclared(true);
  };

  return (
    <div className="age-gate-bg" role="dialog" aria-modal="true" aria-labelledby="age-gate-title">
      <div className="age-gate">
        <h2 id="age-gate-title">Adults only — 18+</h2>
        <p>
          VirtFlirt provides fictional AI-generated adult entertainment. You must be at least 18 and meet any
          higher applicable legal age requirement. Access is restricted where required safeguards cannot be met.
        </p>
        <label className="age-gate-check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>I confirm that I meet the applicable age requirement and am choosing to access adult content.</span>
        </label>
        <div className="age-gate-actions">
          <button type="button" className="consent-btn consent-btn-primary" disabled={!checked} onClick={accept}>
            Continue
          </button>
          <button
            type="button"
            className="consent-btn"
            onClick={() => window.location.assign("https://www.google.com/")}
          >
            Leave
          </button>
        </div>
        <p className="age-gate-links">
          <Link href="/legal/age-and-child-safety">Age Assurance and Child Safety</Link> ·{" "}
          <Link href="/legal/terms-of-service">Terms of Service</Link> ·{" "}
          <Link href="/legal/privacy">Privacy Notice</Link>
        </p>
      </div>
    </div>
  );
}
