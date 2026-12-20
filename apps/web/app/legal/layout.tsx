import Link from "next/link";
import LegalLangNotice from "./LegalLangNotice";
import "./legal.css";

/** Общая обёртка юридических страниц: «хлебные крошки», пометка о языке. */
export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="legal-page">
      <nav className="legal-crumbs" aria-label="Breadcrumb">
        <Link href="/">VirtFlirt</Link>
        <span aria-hidden="true">/</span>
        <Link href="/legal">Legal</Link>
      </nav>
      <LegalLangNotice />
      {children}
    </main>
  );
}
