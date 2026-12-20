import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import LegalDocument from "../LegalDocument";
import CookieRegister from "../CookieRegister";
import CookieSettingsButton from "../../components/CookieSettingsButton";
import { LEGAL_DOCS, getLegalDoc } from "../../../lib/legal/docs";

export const dynamicParams = false;

export function generateStaticParams() {
  return LEGAL_DOCS.map((d) => ({ slug: d.slug }));
}

export function generateMetadata({ params }: { params: { slug: string } }): Metadata {
  const doc = getLegalDoc(params.slug);
  if (!doc) return {};
  return {
    title: `${doc.content.title} | VirtFlirt`,
    description: doc.description,
    robots: { index: true, follow: true },
    openGraph: { title: `${doc.content.title} | VirtFlirt`, description: doc.description, type: "article" },
  };
}

export default function LegalDocPage({ params }: { params: { slug: string } }) {
  const doc = getLegalDoc(params.slug);
  if (!doc) notFound();

  return (
    <LegalDocument doc={doc.content}>
      {doc.slug === "cookies" && (
        <>
          <h2>Cookie Settings register</h2>
          <CookieRegister />
          <div className="legal-actions">
            <CookieSettingsButton className="legal-btn" />
          </div>
        </>
      )}
      {(doc.slug === "withdrawal-form" || doc.slug === "billing-refunds") && (
        <div className="legal-actions">
          <Link className="legal-btn" href="/legal/withdraw">Withdraw from contract online</Link>
        </div>
      )}
      {doc.slug === "content-removal" && (
        <div className="legal-actions">
          <Link className="legal-btn" href="/legal/report">Report content</Link>
          <Link className="legal-btn legal-btn-dark" href="/legal/report?type=intimate_image">Request intimate image removal</Link>
        </div>
      )}
      <div className="legal-related">
        <Link href="/legal">← All legal documents</Link>
      </div>
    </LegalDocument>
  );
}
