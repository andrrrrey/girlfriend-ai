"use client";

/**
 * @file CookieConsent.tsx
 * @description Cookie-баннер и окно «Cookie Settings» (Internal Review, Part V, п. 5;
 * Cookie Notice, раздел 3). Кнопки Accept All / Reject Optional / Manage Preferences
 * одинаково заметны; опциональные категории не отмечены заранее. Окно настроек
 * открывается снова кнопкой «Cookie Settings» в футере (событие OPEN_SETTINGS_EVENT).
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { COOKIE_REGISTER, OPEN_SETTINGS_EVENT, readConsent, saveConsent } from "../../lib/consent";

export default function CookieConsent() {
  const [bannerOpen, setBannerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [analytics, setAnalytics] = useState(false);

  useEffect(() => {
    if (!readConsent()) setBannerOpen(true);
    const open = () => {
      setAnalytics(readConsent()?.analytics === true);
      setSettingsOpen(true);
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, open);
  }, []);

  const decide = (choice: { analytics: boolean }) => {
    saveConsent(choice);
    setBannerOpen(false);
    setSettingsOpen(false);
  };

  return (
    <>
      {bannerOpen && !settingsOpen && (
        <div className="consent-banner" role="region" aria-label="Cookie choices">
          <p>
            We use necessary technologies to keep VirtFlirt secure and provide the features you request. With your
            permission, we also use the optional technologies described in Cookie Settings. You can reject optional
            technologies or change your choices at any time. <Link href="/legal/cookies">Cookie Notice</Link>
          </p>
          <div className="consent-actions">
            <button type="button" className="consent-btn" onClick={() => decide({ analytics: true })}>
              Accept All
            </button>
            <button type="button" className="consent-btn" onClick={() => decide({ analytics: false })}>
              Reject Optional
            </button>
            <button
              type="button"
              className="consent-btn"
              onClick={() => {
                setAnalytics(false);
                setSettingsOpen(true);
              }}
            >
              Manage Preferences
            </button>
          </div>
        </div>
      )}

      {settingsOpen && (
        <div className="consent-modal-bg" role="dialog" aria-modal="true" aria-labelledby="cookie-settings-title">
          <div className="consent-modal">
            <div className="consent-modal-head">
              <h2 id="cookie-settings-title">Cookie Settings</h2>
              <button type="button" className="consent-close" aria-label="Close" onClick={() => setSettingsOpen(false)}>
                ×
              </button>
            </div>
            <p className="consent-muted">
              Choose which optional technologies VirtFlirt may use. Strictly necessary technologies cannot be switched
              off here because the features you request depend on them. See the{" "}
              <Link href="/legal/cookies" onClick={() => setSettingsOpen(false)}>Cookie Notice</Link>.
            </p>

            <div className="consent-category">
              <div className="consent-category-head">
                <b>Strictly necessary</b>
                <span className="consent-muted">Always active</span>
              </div>
              <p className="consent-muted">
                Authentication, security, your consent and age choices, language and content-mode settings.
              </p>
            </div>

            <label className="consent-category consent-toggle">
              <div className="consent-category-head">
                <b>Optional analytics</b>
                <input type="checkbox" checked={analytics} onChange={(e) => setAnalytics(e.target.checked)} />
              </div>
              <p className="consent-muted">
                Usage statistics and technical metrics (PostHog, EU). No session replay, no message or media content.
              </p>
            </label>

            <details className="consent-register">
              <summary>Technologies used ({COOKIE_REGISTER.length})</summary>
              <ul>
                {COOKIE_REGISTER.map((e) => (
                  <li key={e.name}>
                    <b>{e.name}</b> — {e.provider}, {e.type.toLowerCase()}. {e.purpose}. Duration: {e.duration}.{" "}
                    <i>{e.category}</i>
                  </li>
                ))}
              </ul>
            </details>

            <div className="consent-actions">
              <button type="button" className="consent-btn consent-btn-primary" onClick={() => decide({ analytics })}>
                Save choices
              </button>
              <button type="button" className="consent-btn" onClick={() => decide({ analytics: true })}>
                Accept All
              </button>
              <button type="button" className="consent-btn" onClick={() => decide({ analytics: false })}>
                Reject Optional
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
