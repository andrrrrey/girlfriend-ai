"use client";

/**
 * @file tokens/page.tsx
 * @description Покупка кредитов (токенов): открывается кликом по счётчику в
 * хедере. Баланс, пакеты из каталога админки с заранее выбранным пакетом по
 * умолчанию и оплата через CoinGate/UpGate. Пока в админке не выбран пакет по
 * умолчанию — вместо пакетов сообщение об этом.
 */

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "../../context/auth";
import { useT } from "../../context/language";
import { billing, payments, WALLET_CHANGED_EVENT, type BillingProduct, type PaymentProviderId } from "../../lib/api";
import { CheckoutModal, CreditPackGrid, PaymentsStyles } from "../components/CreditPacks";

const CSS = `
.tok-page { padding: 24px 32px; max-width: 900px; width: 100%; box-sizing: border-box; margin: 0 auto;
  font-family: var(--font-main); color: #fff; display: flex; flex-direction: column; gap: 24px; }
.tok-head { padding-bottom: 24px; border-bottom: 1px solid #252525; }
.tok-title { font-size: 28px; font-weight: 700; line-height: 1.1; margin: 0; }
.tok-sub { font-size: 13px; font-weight: 500; color: #969696; margin-top: 8px; line-height: 1.5; }
.tok-balance { display: flex; align-items: center; gap: 16px; padding: 18px 20px; border-radius: 4px;
  border: 1px solid rgba(255,153,206,0.45);
  background: radial-gradient(circle 220px at 0% 50%, rgba(200,40,110,0.35) 0%, transparent 70%), #121012; }
.tok-balance-ico { width: 48px; height: 48px; border-radius: 8px; background: #1e1e1e; border: 0.8px solid rgba(228,0,120,0.3);
  display: flex; align-items: center; justify-content: center; color: #f95bad; flex-shrink: 0; }
.tok-balance-label { font-size: 12px; color: #969696; }
.tok-balance-value { font-size: 32px; font-weight: 700; line-height: 1.1; }
.tok-balance-value.negative { color: #e36466; }
.tok-premium { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; justify-content: space-between;
  padding: 14px 16px; border: 1px solid #313131; border-radius: 4px; background: #161616; font-size: 13px; }
.tok-premium a { color: #f95bad; font-weight: 600; text-decoration: none; white-space: nowrap; }
.tok-premium a:hover { text-decoration: underline; }
@media (max-width: 768px) { .tok-page { padding: 16px; } .tok-balance-value { font-size: 26px; } }
`;

export default function TokensPage() {
  const { t, lang } = useT();
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const [catalog, setCatalog] = useState<{ products: BillingProduct[]; providers: PaymentProviderId[] } | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [selected, setSelected] = useState<BillingProduct | null>(null);

  useEffect(() => {
    payments
      .getCatalog()
      .then(setCatalog)
      .catch(() => {
        setCatalogError(true);
        setCatalog({ products: [], providers: [] });
      });
  }, []);

  // Баланс и блокировка покупок — только для вошедшего пользователя.
  useEffect(() => {
    if (authLoading || !user) return;
    let cancelled = false;
    const loadWallet = () =>
      billing
        .getWallet()
        .then((w) => { if (!cancelled) setBalance(w.available); })
        .catch(() => undefined);
    loadWallet();
    payments
      .getSubscription()
      .then((s) => { if (!cancelled) setBlocked(s.paymentsBlocked); })
      .catch(() => undefined);
    window.addEventListener(WALLET_CHANGED_EVENT, loadWallet);
    return () => {
      cancelled = true;
      window.removeEventListener(WALLET_CHANGED_EVENT, loadWallet);
    };
  }, [authLoading, user]);

  const purchasable = Boolean(catalog && catalog.providers.length > 0);
  const buy = (product: BillingProduct) => {
    if (!user) {
      router.push("/login");
      return;
    }
    setSelected(product);
  };

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <PaymentsStyles />
      <div className="tok-page pay-root">
        <div className="tok-head">
          <h1 className="tok-title">{t("tokens.title")}</h1>
          <div className="tok-sub">{t("tokens.subtitle")}</div>
        </div>

        {user && balance !== null && (
          <div className="tok-balance">
            <div className="tok-balance-ico" aria-hidden>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M14.5 9.5c-.5-1-1.5-1.5-2.5-1.5-1.5 0-2.5.8-2.5 2s1 1.7 2.5 2 2.5.8 2.5 2-1 2-2.5 2c-1 0-2-.5-2.5-1.5M12 6.5V8M12 16v1.5" />
              </svg>
            </div>
            <div>
              <div className="tok-balance-label">{t("tokens.balance")}</div>
              <div className={`tok-balance-value${balance < 0 ? " negative" : ""}`}>{balance.toLocaleString(lang)}</div>
            </div>
          </div>
        )}

        <section>
          <h2 className="pay-h2">{t("tokens.choosePack")}</h2>
          <div className="pay-muted">{t("pay.creditsSubtitle")}</div>
          {blocked && <div className="pay-error" style={{ marginTop: 8 }}>{t("pay.errorBlocked")}</div>}
          {catalogError && <div className="pay-error" style={{ marginTop: 8 }}>{t("pay.errorGeneric")}</div>}
          {catalog && !catalogError && !purchasable && catalog.products.length > 0 && (
            <div className="pay-muted" style={{ marginTop: 8 }}>{t("pay.unavailable")}</div>
          )}
          {catalog && !catalogError && (
            <CreditPackGrid
              products={catalog.products}
              buyDisabled={!purchasable || blocked}
              buyLabel={user ? t("pay.buy") : t("pay.loginRequired")}
              onBuy={buy}
            />
          )}
        </section>

        <div className="tok-premium">
          <span className="pay-muted">{t("tokens.premiumHint")}</span>
          <Link href="/subscription">{t("tokens.premiumLink")}</Link>
        </div>
      </div>

      {selected && catalog && (
        <CheckoutModal product={selected} providers={catalog.providers} onClose={() => setSelected(null)} />
      )}
    </>
  );
}
