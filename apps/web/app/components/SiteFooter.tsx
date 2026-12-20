import Link from "next/link";
import CookieSettingsButton from "./CookieSettingsButton";
import { FOOTER_LEGAL_LINKS } from "../../lib/legal/docs";

/**
 * Футер всех страниц: юридические ссылки, кнопка «Cookie Settings» и реквизиты
 * оператора (Internal Review, раздел 15: название, HE, адрес, телефон, ссылки).
 */
export default function SiteFooter() {
  return (
    <footer className="site-footer">
      <nav className="site-footer-links" aria-label="Legal">
        {FOOTER_LEGAL_LINKS.map((l) => (
          <Link key={l.href} href={l.href}>
            {l.label}
          </Link>
        ))}
        <CookieSettingsButton className="site-footer-cookie" />
      </nav>
      <p>
        VirtFlirt.ai is operated by V.L. CINTARA LIMITED, a company registered in the Republic of Cyprus.
      </p>
      <p>
        Company Registration Number: HE 499710 · Tax Identification Number (TIN/TIC): 60420775E
      </p>
      <p>
        Registered Office: Grigoriou Vernardaki, 8, Agios Athanasios, 4102, Limassol, Cyprus.
      </p>
      <p>
        Support: <a href="mailto:support@virtflirt.ai">support@virtflirt.ai</a> · Privacy:{" "}
        <a href="mailto:privacy@virtflirt.ai">privacy@virtflirt.ai</a> · Abuse reports:{" "}
        <a href="mailto:abuse@virtflirt.ai">abuse@virtflirt.ai</a> · Phone:{" "}
        <a href="tel:+35796204356">+357 96 204356</a>
      </p>
      <p>18+ only. All characters are fictional and AI-generated.</p>
      <p className="site-footer-copy">© 2026 VirtFlirt.ai. All rights reserved.</p>
    </footer>
  );
}
