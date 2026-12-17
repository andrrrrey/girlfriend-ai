/** Юридические реквизиты оператора сайта — мелким приглушённым текстом внизу страниц. */
export default function SiteFooter() {
  return (
    <footer className="site-footer">
      <p>
        VirtFlirt.ai is operated by V.L. CINTARA LIMITED, a company registered in the Republic of Cyprus.
      </p>
      <p>
        Company Registration Number: HE 499710 · Tax Identification Number (TIC): 60420775E
      </p>
      <p>
        Registered Office: Grigoriou Vernardaki, 8, Agios Athanasios, 4102, Limassol, Cyprus.
      </p>
      <p>
        Email: <a href="mailto:support@virtflirt.ai">support@virtflirt.ai</a> · Phone:{" "}
        <a href="tel:+35796204356">+357 96 204356</a>
      </p>
      <p className="site-footer-copy">© 2026 VirtFlirt.ai. All rights reserved.</p>
    </footer>
  );
}
