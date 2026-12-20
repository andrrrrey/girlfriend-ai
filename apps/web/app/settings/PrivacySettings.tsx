"use client";

/**
 * Раздел «Privacy and consents» страницы настроек: отзыв/выдача явного согласия на
 * чувствительные данные в AI-чате, рассылка, Cookie Settings (Internal Review, Part V, п. 3–5).
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "../../context/auth";
import { legal, type LegalConsents } from "../../lib/api";
import { openCookieSettings } from "../../lib/consent";

export function PrivacySettings() {
  const { user } = useAuth();
  const [consents, setConsents] = useState<LegalConsents | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    legal.getConsents().then(setConsents).catch(() => setError("Could not load your privacy choices."));
  }, [user]);

  if (!user) return null;

  const update = async (data: { sensitive?: boolean; marketing?: boolean; acceptTerms?: true }) => {
    setBusy(true);
    setError(null);
    try {
      setConsents(await legal.updateConsents(data));
    } catch {
      setError("Could not save your choice. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const withdrawSensitive = () => {
    if (
      confirm(
        "Withdraw consent? AI chat depends on this processing and will stop working until you give consent again. Other features are not affected.",
      )
    ) {
      void update({ sensitive: false });
    }
  };

  return (
    <section className="privacy-settings">
      <style>{CSS}</style>
      <h2>Privacy and consents</h2>
      {error && <p className="privacy-error">{error}</p>}
      {consents && (
        <>
          <div className="privacy-row">
            <div>
              <b>Sensitive information in AI conversations</b>
              <p>
                {consents.sensitive
                  ? `Explicit consent given${consents.sensitiveConsentAt ? ` on ${new Date(consents.sensitiveConsentAt).toLocaleDateString()}` : ""}. AI chat is enabled.`
                  : "No consent. AI chat asks for consent before your first message."}
              </p>
            </div>
            {consents.sensitive ? (
              <button className="privacy-btn" disabled={busy} onClick={withdrawSensitive}>Withdraw consent</button>
            ) : (
              <Link className="privacy-btn" href="/chat">Enable in chat</Link>
            )}
          </div>
          <label className="privacy-row privacy-check">
            <div>
              <b>News and offers by email</b>
              <p>Email me occasional VirtFlirt news and offers. I can unsubscribe at any time.</p>
            </div>
            <input
              type="checkbox"
              checked={consents.marketing}
              disabled={busy}
              onChange={(e) => void update({ marketing: e.target.checked })}
            />
          </label>
          {consents.termsVersion !== consents.currentTermsVersion && (
            <div className="privacy-row">
              <div>
                <b>Terms of Service</b>
                <p>
                  Please review the current <Link href="/legal/terms-of-service" target="_blank">Terms of Service</Link>{" "}
                  (version {consents.currentTermsVersion}).
                </p>
              </div>
              <button className="privacy-btn" disabled={busy} onClick={() => void update({ acceptTerms: true })}>
                I agree
              </button>
            </div>
          )}
        </>
      )}
      <div className="privacy-row">
        <div>
          <b>Cookies and similar technologies</b>
          <p>Change optional analytics choices at any time.</p>
        </div>
        <button className="privacy-btn" onClick={openCookieSettings}>Cookie Settings</button>
      </div>
      <p className="privacy-note">
        To exercise your data rights, contact <a href="mailto:privacy@virtflirt.ai">privacy@virtflirt.ai</a>. See the{" "}
        <Link href="/legal/privacy">Privacy Notice</Link>. We do not use your conversations or content to train AI models.
      </p>
    </section>
  );
}

const CSS = `
.privacy-settings { display: flex; flex-direction: column; gap: 10px; padding-bottom: 32px; }
.privacy-settings h2 { font-size: 20px; margin: 8px 0 4px; }
.privacy-row { display: flex; gap: 16px; align-items: center; justify-content: space-between; background: #1a1a1a;
  border: 1px solid #313131; border-radius: 8px; padding: 12px 14px; }
.privacy-row p { margin: 4px 0 0; font-size: 12px; color: #969696; line-height: 1.5; }
.privacy-row a, .privacy-note a { color: #f95bad; text-decoration: none; }
.privacy-check { cursor: pointer; }
.privacy-btn { flex-shrink: 0; min-height: 34px; padding: 0 14px; border-radius: 6px; border: 1px solid #444; background: #242424;
  color: #fff !important; font-size: 13px; font-weight: 500; font-family: inherit; cursor: pointer; display: inline-flex; align-items: center; text-decoration: none; }
.privacy-btn:disabled { opacity: 0.6; cursor: not-allowed; }
.privacy-note { font-size: 12px; color: #969696; line-height: 1.6; margin: 4px 0 0; }
.privacy-error { color: #e36466; font-size: 13px; margin: 0; }
`;
