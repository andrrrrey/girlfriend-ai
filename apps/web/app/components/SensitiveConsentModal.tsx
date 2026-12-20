"use client";

/**
 * @file SensitiveConsentModal.tsx
 * @description Явное согласие на обработку чувствительных данных в AI-чате
 * (Internal Review, Part V, п. 3; GDPR ст. 9). Показывается ДО первой отправки
 * сообщения. Галочка не отмечена заранее; отозвать можно в Settings → Privacy
 * или по privacy@virtflirt.ai — тогда чат перестаёт работать.
 */

import { useState } from "react";
import Link from "next/link";
import { legal } from "../../lib/api";

export default function SensitiveConsentModal({
  onEnabled,
  onClose,
}: {
  onEnabled: () => void;
  onClose: () => void;
}) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enable = async () => {
    if (!checked) return;
    setBusy(true);
    setError(null);
    try {
      await legal.updateConsents({ sensitive: true });
      onEnabled();
    } catch {
      setError("Could not save your choice. Please try again.");
      setBusy(false);
    }
  };

  return (
    <div className="consent-modal-bg" role="dialog" aria-modal="true" aria-labelledby="sensitive-consent-title">
      <div className="consent-modal">
        <h2 id="sensitive-consent-title">Your sensitive information in AI conversations</h2>
        <p className="consent-muted" style={{ fontSize: 13 }}>
          You are interacting with a fictional, computer-generated character, not a real person.
        </p>
        <p>
          Your messages, choices and generated responses may reveal information about your sex life, sexual
          orientation, health or other sensitive matters. To deliver this feature, V.L. CINTARA LIMITED and providers
          acting for it process that information to generate responses, maintain relevant context and apply the safety
          controls described in the <Link href="/legal/privacy" target="_blank">Privacy Notice</Link>. Avoid
          identifying yourself or others in prompts.
        </p>
        <label className="age-gate-check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>
            I explicitly consent to this processing of sensitive personal data for the purposes described above. I
            understand that I can withdraw this consent through the feature&apos;s settings or privacy@virtflirt.ai, and
            that the dependent feature will then stop.
          </span>
        </label>
        <p className="consent-muted">We do not use your conversations or content to train AI models.</p>
        {error && <p className="consent-muted" style={{ color: "#e36466" }}>{error}</p>}
        <div className="consent-actions">
          <button type="button" className="consent-btn consent-btn-primary" disabled={!checked || busy} onClick={enable}>
            Enable this feature
          </button>
          <button type="button" className="consent-btn" disabled={busy} onClick={onClose}>
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}
