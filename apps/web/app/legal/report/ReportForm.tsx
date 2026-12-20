"use client";

/**
 * Публичная форма жалобы (Internal Review, Part V, п. 11; Content Reporting and Removal
 * Policy). Доступна без аккаунта. Две вкладки: «Report content» и «Request intimate
 * image removal» (локатор, контакт, заявление о добросовестности, электронная подпись).
 * Копию незаконного материала не запрашиваем.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useAuth } from "../../../context/auth";
import { ApiError, legal } from "../../../lib/api";
import TurnstileWidget from "../../components/TurnstileWidget";

type Kind = "report" | "intimate_image";

const REASONS: { key: string; label: string }[] = [
  { key: "illegal_content", label: "Illegal content" },
  { key: "child_safety", label: "Child safety concern (minor or childlike sexual content)" },
  { key: "non_consensual", label: "Non-consensual or exploitative content" },
  { key: "real_person_likeness", label: "Real-person likeness or impersonation" },
  { key: "harassment_hate", label: "Harassment, hate or violence" },
  { key: "intellectual_property", label: "Copyright or other intellectual property" },
  { key: "other_violation", label: "Other violation of our policies" },
];

export default function ReportForm() {
  const params = useSearchParams();
  const { user } = useAuth();
  const [kind, setKind] = useState<Kind>(params.get("type") === "intimate_image" ? "intimate_image" : "report");
  const [contentUrl, setContentUrl] = useState(params.get("url") ?? "");
  const [reasons, setReasons] = useState<string[]>([]);
  const [details, setDetails] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [signature, setSignature] = useState("");
  const [goodFaith, setGoodFaith] = useState(false);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json())
      .then((d: { turnstileSiteKey: string | null }) => setTurnstileSiteKey(d.turnstileSiteKey))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (user) setEmail((v) => v || user.email);
  }, [user]);

  const onVerify = useCallback((t: string) => setTurnstileToken(t), []);
  const onExpire = useCallback(() => setTurnstileToken(undefined), []);

  const isIntimate = kind === "intimate_image";
  const needsCaptcha = !user && !!turnstileSiteKey;
  const canSubmit =
    !busy && contentUrl.trim().length >= 3 && (!needsCaptcha || !!turnstileToken) &&
    (isIntimate
      ? goodFaith && signature.trim().length >= 2 && /\S+@\S+\.\S+/.test(email)
      : reasons.length > 0 || details.trim().length > 0);

  const toggleReason = (key: string) =>
    setReasons((prev) => (prev.includes(key) ? prev.filter((r) => r !== key) : [...prev, key]));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const r = await legal.report({
        kind,
        contentUrl: contentUrl.trim(),
        reasons: isIntimate ? ["non_consensual_intimate_image"] : reasons,
        details: details.trim() || undefined,
        name: name.trim() || undefined,
        email: email.trim() || undefined,
        signature: isIntimate ? signature.trim() : undefined,
        goodFaith: isIntimate ? goodFaith : undefined,
        turnstileToken,
      });
      setReference(r.reference);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 429
          ? "Too many attempts. Please wait a minute and try again, or email abuse@virtflirt.ai."
          : "We could not submit your report. Please try again or email abuse@virtflirt.ai.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (reference) {
    return (
      <div className="legal-receipt" role="status">
        Your report has been received. Reference: <b>{reference}</b>. We will review it under the{" "}
        <Link href="/legal/content-removal">Content Removal Policy</Link>. Do not send further copies of suspected
        illegal material. For immediate danger, contact local emergency services.
      </div>
    );
  }

  return (
    <>
      <div className="legal-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={!isIntimate} className={`legal-tab${!isIntimate ? " active" : ""}`}
          onClick={() => setKind("report")}>
          Report content
        </button>
        <button type="button" role="tab" aria-selected={isIntimate} className={`legal-tab${isIntimate ? " active" : ""}`}
          onClick={() => setKind("intimate_image")}>
          Request intimate image removal
        </button>
      </div>

      <form className="legal-form" onSubmit={submit}>
        {isIntimate ? (
          <p className="legal-note">
            Use this form if an intimate image or video of you (or of a person you are authorised to represent) was
            published on VirtFlirt without consent. You do not need an account, subscription, copyright registration
            or court order. Do not attach or send the material itself.
          </p>
        ) : (
          <p className="legal-note">
            Reports are free and may be submitted without an account. For copyright claims, also see the{" "}
            <Link href="/legal/copyright">Copyright and IP Complaints Policy</Link>. To appeal a moderation decision,
            see <Link href="/legal/complaints-and-appeals">Complaints and Appeals</Link>.
          </p>
        )}

        <label>
          Where is the content? (link to the page, character, image or other locator)
          <input type="text" value={contentUrl} onChange={(e) => setContentUrl(e.target.value)} maxLength={2000} required
            placeholder="https://virtflirt.ai/..." />
        </label>

        {!isIntimate && (
          <fieldset style={{ border: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 8 }}>
            <legend style={{ fontSize: 13, color: "#d0d0d0", marginBottom: 6 }}>Reason</legend>
            {REASONS.map((r) => (
              <label key={r.key} className="legal-check">
                <input type="checkbox" checked={reasons.includes(r.key)} onChange={() => toggleReason(r.key)} />
                <span>{r.label}</span>
              </label>
            ))}
          </fieldset>
        )}

        <label>
          {isIntimate ? "Additional context (optional)" : "Explain why the content should be reviewed (optional)"}
          <textarea value={details} onChange={(e) => setDetails(e.target.value)} maxLength={4000} />
        </label>

        <label>
          Your name {isIntimate ? "" : "(optional)"}
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
        </label>
        <label>
          Your email {isIntimate ? "" : "(optional — needed for a reply and for statutory notices)"}
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} required={isIntimate} />
        </label>
        {!isIntimate && (
          <p className="legal-note">
            Under the EU Digital Services Act, a notice about illegal content should include your name and email,
            except for reports concerning child sexual abuse material, which you may submit anonymously.
          </p>
        )}

        {isIntimate && (
          <>
            <label className="legal-check">
              <input type="checkbox" checked={goodFaith} onChange={(e) => setGoodFaith(e.target.checked)} />
              <span>
                I state in good faith that this intimate image or video was published without the consent of the person
                shown, and that I am that person or am authorised to act on their behalf.
              </span>
            </label>
            <label>
              Electronic signature (type your full name)
              <input type="text" value={signature} onChange={(e) => setSignature(e.target.value)} maxLength={200} required />
            </label>
          </>
        )}

        {needsCaptcha && turnstileSiteKey && (
          <TurnstileWidget siteKey={turnstileSiteKey} onVerify={onVerify} onExpire={onExpire} />
        )}
        {error && <div className="legal-error">{error}</div>}
        <div className="legal-actions">
          <button type="submit" className="legal-btn" disabled={!canSubmit}>
            {busy ? "Submitting…" : isIntimate ? "Submit removal request" : "Submit report"}
          </button>
        </div>
      </form>
    </>
  );
}
