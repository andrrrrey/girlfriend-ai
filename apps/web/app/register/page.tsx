"use client";

import React, { useState, useCallback, useEffect } from "react";
import Link from "next/link";
import { useAuth } from "../../context/auth";
import { useT } from "../../context/language";
import Logo from "../components/Logo";
import TurnstileWidget from "../components/TurnstileWidget";
import { returnToPath } from "../../lib/returnTo";

export default function RegisterPage() {
  const { register } = useAuth();
  const { t, lang } = useT();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  // Подтверждение 18+: null = не отвечено, true/false = ответ пользователя.
  const [isAdult, setIsAdult] = useState<boolean | null>(null);
  // Принятие Terms of Service и необязательная рассылка (Internal Review, Part V, п. 2 и 4).
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [marketingOptIn, setMarketingOptIn] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | undefined>(undefined);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json())
      .then((d: { turnstileSiteKey: string | null }) => setTurnstileSiteKey(d.turnstileSiteKey))
      .catch(() => {});
  }, []);

  const handleTurnstileVerify = useCallback((token: string) => setTurnstileToken(token), []);
  const handleTurnstileExpire = useCallback(() => setTurnstileToken(undefined), []);

  const canSubmit = (!turnstileSiteKey || !!turnstileToken) && isAdult === true && termsAccepted;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccess("");

    if (isAdult === null) {
      setError(t("auth.ageRequired"));
      return;
    }
    if (!isAdult || !termsAccepted) return;

    if (password !== confirmPassword) {
      setError(t("auth.passwordsNoMatch"));
      return;
    }

    if (password.length < 6) {
      setError(t("auth.minChars"));
      return;
    }

    setSubmitting(true);
    try {
      const result = await register(email, password, turnstileToken, isAdult, marketingOptIn);
      if (result && (result as any).message) {
        setSuccess(t("auth.confirmEmailSent", { email }));
      } else {
        window.location.href = returnToPath();
      }
    } catch (err: any) {
      setError(err.message || t("auth.registrationFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  const inputStyle = (field: string): React.CSSProperties => ({
    ...styles.input,
    borderColor: focusedField === field ? "#f95bad" : "#313131",
    boxShadow: focusedField === field ? "0 0 0 2px rgba(249,91,173,0.15)" : "none",
  });

  return (
    <div style={styles.page}>
      <form onSubmit={handleSubmit} style={styles.card}>
        <div style={styles.logoRow}>
          <Logo />
        </div>

        <h1 style={styles.title}>{t("auth.registerTitle")}</h1>

        {error && <div style={styles.error}>{error}</div>}
        {success && <div style={styles.successBox}>{success}</div>}

        {!success && (
          <>
            <label style={styles.label}>{t("auth.email")}</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onFocus={() => setFocusedField("email")}
              onBlur={() => setFocusedField(null)}
              required
              style={inputStyle("email")}
              placeholder="email@example.com"
            />

            <label style={styles.label}>{t("auth.password")}</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onFocus={() => setFocusedField("password")}
              onBlur={() => setFocusedField(null)}
              required
              style={inputStyle("password")}
              placeholder={t("auth.minChars")}
            />

            <label style={styles.label}>{t("auth.confirmPassword")}</label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              onFocus={() => setFocusedField("confirmPassword")}
              onBlur={() => setFocusedField(null)}
              required
              style={inputStyle("confirmPassword")}
              placeholder={t("auth.repeatPassword")}
            />

            <label style={styles.label}>{t("auth.ageQuestion")}</label>
            <div style={styles.ageRow}>
              <button
                type="button"
                onClick={() => setIsAdult(true)}
                style={{
                  ...styles.ageBtn,
                  ...(isAdult === true ? styles.ageBtnActive : {}),
                }}
              >
                {t("auth.ageYes")}
              </button>
              <button
                type="button"
                onClick={() => setIsAdult(false)}
                style={{
                  ...styles.ageBtn,
                  ...(isAdult === false ? styles.ageBtnActive : {}),
                }}
              >
                {t("auth.ageNo")}
              </button>
            </div>
            {isAdult === false && (
              <div style={styles.ageNote}>{ADULTS_ONLY_NOTE[lang] ?? ADULTS_ONLY_NOTE.en}</div>
            )}

            <label style={styles.consentRow}>
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => setTermsAccepted(e.target.checked)}
                style={styles.consentBox}
              />
              <span>
                I agree to the{" "}
                <Link href="/legal/terms-of-service" target="_blank" style={styles.link}>
                  Terms of Service
                </Link>{" "}
                and confirm that I meet the applicable age requirement.
              </span>
            </label>
            <p style={styles.consentNote}>
              Our{" "}
              <Link href="/legal/privacy" target="_blank" style={styles.link}>
                Privacy Notice
              </Link>{" "}
              explains how V.L. CINTARA LIMITED uses personal data, including information processed for AI responses
              and safety checks.
            </p>
            <label style={styles.consentRow}>
              <input
                type="checkbox"
                checked={marketingOptIn}
                onChange={(e) => setMarketingOptIn(e.target.checked)}
                style={styles.consentBox}
              />
              <span>Email me occasional VirtFlirt news and offers. I can unsubscribe at any time.</span>
            </label>

            {turnstileSiteKey && (
              <TurnstileWidget
                siteKey={turnstileSiteKey}
                onVerify={handleTurnstileVerify}
                onExpire={handleTurnstileExpire}
              />
            )}

            <button
              type="submit"
              disabled={submitting || !canSubmit}
              style={{ ...styles.button, opacity: submitting || !canSubmit ? 0.7 : 1 }}
            >
              {submitting ? t("auth.creating") : t("auth.createAccount")}
            </button>
          </>
        )}

        <p style={styles.footer}>
          {t("auth.haveAccount")}{" "}
          <Link href="/login" style={styles.link}>
            {t("auth.signIn")}
          </Link>
        </p>
      </form>
    </div>
  );
}

/** Сервис только для взрослых: при ответе «нет» регистрация недоступна. */
const ADULTS_ONLY_NOTE: Record<string, string> = {
  en: "VirtFlirt is available to adults (18+) only. You cannot create an account.",
  ru: "VirtFlirt доступен только совершеннолетним (18+). Создать аккаунт нельзя.",
  de: "VirtFlirt ist nur für Erwachsene (18+) verfügbar. Ein Konto kann nicht erstellt werden.",
  fr: "VirtFlirt est réservé aux adultes (18+). Vous ne pouvez pas créer de compte.",
};

const styles: Record<string, React.CSSProperties> = {
  consentRow: {
    display: "flex",
    gap: 8,
    alignItems: "flex-start",
    fontSize: 13,
    lineHeight: 1.5,
    color: "#d0d0d0",
    marginTop: 14,
    cursor: "pointer",
  },
  consentBox: { marginTop: 3, flexShrink: 0 },
  consentNote: { fontSize: 12, lineHeight: 1.5, color: "#969696", margin: "8px 0 0" },
  page: {
    minHeight: "100vh",
    background: "#090909",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
  card: {
    background: "#1a1a1a",
    border: "1px solid #313131",
    borderRadius: 16,
    padding: "40px 35px",
    width: 420,
    maxWidth: "90vw",
  },
  logoRow: {
    display: "flex",
    alignItems: "center",
    marginBottom: 32,
  },
  title: {
    color: "#fff",
    fontSize: 24,
    fontWeight: 700,
    marginBottom: 24,
    marginTop: 0,
  },
  label: {
    display: "block",
    color: "#969696",
    fontSize: 12,
    fontWeight: 500,
    marginBottom: 8,
    marginTop: 16,
  },
  input: {
    width: "100%",
    background: "#111",
    border: "1px solid #313131",
    borderRadius: 8,
    padding: "12px 15px",
    color: "#fff",
    fontSize: 14,
    outline: "none",
    boxSizing: "border-box" as const,
    transition: "border-color 0.15s ease, box-shadow 0.15s ease",
  },
  button: {
    width: "100%",
    background: "linear-gradient(135deg, #f95bad, #e0359e)",
    border: "none",
    color: "#fff",
    padding: 14,
    borderRadius: 8,
    fontSize: 15,
    fontWeight: 700,
    cursor: "pointer",
    marginTop: 28,
    transition: "opacity 0.15s ease",
  },
  error: {
    background: "rgba(255,118,117,0.1)",
    border: "1px solid rgba(255,118,117,0.4)",
    borderRadius: 8,
    padding: "10px 14px",
    color: "#ff7675",
    fontSize: 13,
    marginBottom: 10,
  },
  successBox: {
    background: "rgba(249,91,173,0.1)",
    border: "1px solid rgba(249,91,173,0.4)",
    borderRadius: 8,
    padding: "14px",
    color: "#f95bad",
    fontSize: 14,
    marginBottom: 10,
    lineHeight: 1.5,
  },
  footer: {
    color: "#969696",
    fontSize: 13,
    marginTop: 20,
    textAlign: "center" as const,
  },
  link: { color: "#f95bad", textDecoration: "none" },
  ageRow: {
    display: "flex",
    gap: 10,
  },
  ageBtn: {
    flex: 1,
    background: "#111",
    border: "1px solid #313131",
    borderRadius: 8,
    padding: "12px 15px",
    color: "#fff",
    fontSize: 14,
    fontWeight: 600,
    cursor: "pointer",
    transition: "border-color 0.15s ease, background 0.15s ease",
  },
  ageBtnActive: {
    borderColor: "#f95bad",
    background: "rgba(249,91,173,0.12)",
    boxShadow: "0 0 0 2px rgba(249,91,173,0.15)",
  },
  ageNote: {
    marginTop: 10,
    color: "#f9a03f",
    fontSize: 12,
    lineHeight: 1.4,
  },
};
