import type { Metadata } from "next";
import Link from "next/link";
import LegalDocument from "./LegalDocument";
import CookieSettingsButton from "../components/CookieSettingsButton";
import { LEGAL_DOCS, LEGAL_GROUP_TITLES, LEGAL_INFORMATION, type LegalGroup } from "../../lib/legal/docs";

export const metadata: Metadata = {
  title: "Legal Information and Company Details | VirtFlirt",
  description:
    "VirtFlirt is operated by V.L. CINTARA LIMITED (Cyprus, HE 499710). Company details, contacts and all legal documents.",
  robots: { index: true, follow: true },
};

const GROUP_ORDER: LegalGroup[] = ["core", "rules", "reports", "ai", "integrations", "withdrawal"];

/**
 * Хаб юридических документов: Legal Information and Company Details (документ 01),
 * список всех документов по группам и действия (отказ от договора, жалоба, cookie).
 * Список «Documents governing…» из документа 01 заменён карточками — те же ссылки.
 */
export default function LegalHubPage() {
  const docsListIdx = LEGAL_INFORMATION.blocks.findIndex(
    (b) => b.t === "h2" && b.x.startsWith("Documents governing"),
  );
  const head = docsListIdx >= 0 ? LEGAL_INFORMATION.blocks.slice(0, docsListIdx) : LEGAL_INFORMATION.blocks;
  // После списка документов — абзацы о выходе из договора и характере сервиса.
  const tail = docsListIdx >= 0
    ? LEGAL_INFORMATION.blocks.slice(docsListIdx + 1).filter((b) => b.t !== "li")
    : [];

  return (
    <div className="legal-hub">
      <LegalDocument doc={{ ...LEGAL_INFORMATION, blocks: head }} />

      <h2>Documents governing and explaining the service</h2>
      <div className="legal-hub-groups">
        {GROUP_ORDER.map((group) => (
          <section className="legal-hub-group" key={group}>
            <h3>{LEGAL_GROUP_TITLES[group]}</h3>
            <ul>
              {LEGAL_DOCS.filter((d) => d.group === group).map((d) => (
                <li key={d.slug}>
                  <Link href={`/legal/${d.slug}`}>{d.content.title}</Link>
                </li>
              ))}
              {group === "withdrawal" && (
                <li>
                  <Link href="/legal/withdraw">Withdraw from contract (online)</Link>
                </li>
              )}
              {group === "reports" && (
                <li>
                  <Link href="/legal/report">Report content or request removal</Link>
                </li>
              )}
            </ul>
          </section>
        ))}
      </div>

      <div className="legal-actions">
        <Link className="legal-btn" href="/legal/withdraw">Withdraw from contract</Link>
        <Link className="legal-btn legal-btn-dark" href="/legal/report">Report content</Link>
        <CookieSettingsButton className="legal-btn legal-btn-dark" />
      </div>

      {tail.length > 0 && <LegalDocument doc={{ ...LEGAL_INFORMATION, title: "", version: null, blocks: tail }} />}
    </div>
  );
}
