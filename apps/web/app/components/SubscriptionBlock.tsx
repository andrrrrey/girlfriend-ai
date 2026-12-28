"use client";

import { Icon, type IconName } from "./icons";
import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../../context/auth";
import { useT } from "../../context/language";
import type { TKey } from "../../lib/i18n";
import {
  payments,
  type BillingProduct,
  type OwnSubscription,
  type PaymentProviderId,
  type PaymentSummary,
} from "../../lib/api";
import {
  CheckoutModal,
  CreditPackGrid,
  PaymentsStyles,
  TOKEN_RULES_TEXT,
  formatMoney,
  isYearly,
  paymentErrorKey,
  planTitle,
} from "./CreditPacks";

/* ═══════════════════════════════════════
   Shared subscription block — used both in the profile Subscription tab
   and on the standalone /subscription page: Premium, credit packs, checkout
   and payment history. Цены и способы оплаты приходят с сервера.
═══════════════════════════════════════ */

/** Предупреждаем о конце Premium без автопродления за столько дней. */
const EXPIRY_WARNING_DAYS = 7;

/**
 * Что на самом деле отличает тарифы. free/premium: число, «∞» или true/false.
 * Источники: лимиты — FREE_LIMITS в apps/api/src/demo/demo.service.ts; форматы,
 * количество и «фото в видео» — generation/page.tsx; водяной знак —
 * generation.controller.ts (download); главы — games.service.ts (hasFullAccess).
 * Меняете правило там — обновите строку здесь.
 */
const FEATURES: { icon: IconName; labelKey: TKey; free: string | boolean; premium: string | boolean }[] = [
  { icon: "heart",  labelKey: "profile.featCharacters",  free: "1",   premium: "∞" },
  { icon: "chat",   labelKey: "profile.featChats",       free: "3",   premium: "∞" },
  { icon: "chat",   labelKey: "profile.featMessages",    free: "20",  premium: "∞" },
  { icon: "image",  labelKey: "profile.featImages",      free: "3",   premium: "∞" },
  { icon: "video",  labelKey: "profile.featVideos",      free: false, premium: true },
  { icon: "camera", labelKey: "profile.featFormats",     free: false, premium: true },
  { icon: "image",  labelKey: "profile.featBatch",       free: false, premium: true },
  { icon: "video",  labelKey: "profile.featImg2Vid",     free: false, premium: true },
  { icon: "star",   labelKey: "profile.featNoWatermark", free: false, premium: true },
  { icon: "masks",  labelKey: "profile.featGames",       free: false, premium: true },
];

function PlanCell({ value }: { value: string | boolean }) {
  return (
    <div className="pp-cmp-cell">
      {value === true ? <IcoCheckCircle /> : value === false ? <IcoXCircle /> : <span className="pp-cmp-val">{value}</span>}
    </div>
  );
}

function IcoCheckCircle() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9.5" stroke="#C1F0AA" strokeWidth="1.4"/>
      <path d="M8 12l3 3 5-5" stroke="#C1F0AA" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

function IcoXCircle() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9.5" stroke="#848484" strokeWidth="1.4"/>
      <path d="M15 9l-6 6M9 9l6 6" stroke="#848484" strokeWidth="1.4" strokeLinecap="round"/>
    </svg>
  );
}

/** Карточки тарифов. */
const PLAN_CSS = `
.plan-toggle { display: inline-flex; gap: 4px; padding: 4px; border: 1px solid #313131; border-radius: 6px; background: #161616; margin-bottom: 12px; }
.plan-toggle button { min-height: 36px; padding: 0 16px; border: none; border-radius: 4px; background: transparent; color: #d0d0d0;
  font-size: 13px; font-weight: 600; font-family: var(--font-main); cursor: pointer; }
.plan-toggle button[aria-pressed="true"] { background: #f95bad; color: #fff; }
.plan-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 8px; }
.plan-card { display: flex; flex-direction: column; gap: 10px; padding: 20px 16px; border: 1px solid #313131; border-radius: 4px; background: #161616; }
.plan-card.featured { border-color: rgba(255,153,206,0.6); }
.plan-name { font-size: 20px; font-weight: 700; }
.plan-price { font-size: 28px; font-weight: 700; line-height: 1.1; }
.plan-price span { font-size: 13px; font-weight: 500; color: #969696; }
.plan-tokens { font-size: 13px; color: #d0d0d0; flex: 1; line-height: 1.5; }
`;

/**
 * Standalone CSS for the subscription block. The profile page already defines
 * these classes as part of its own stylesheet, so it does NOT need this — but
 * the /subscription page includes it via <SubscriptionBlockStyles />.
 */
export const SUBSCRIPTION_CSS = `
.pp-sub { display: flex; gap: 8px; align-items: flex-start; }
.pp-sub-card {
  flex: 0 0 300px; width: 300px; min-height: 416px;
  border: 1px solid rgba(255,153,206,0.6); border-radius: 4px;
  padding: 20px 16px; display: flex; flex-direction: column; gap: 12px;
  align-items: center; text-align: center;
  background:
    radial-gradient(circle 160px at 50% 60%, rgba(200,40,110,0.55) 0%, rgba(100,15,60,0.25) 50%, transparent 72%),
    linear-gradient(180deg, #0d080e 0%, #120a12 100%);
}
.pp-sub-icon {
  width: 54px; height: 54px;
  background: #1e1e1e; border: 0.8px solid rgba(228,0,120,0.3);
  border-radius: 8px; display: flex; align-items: center; justify-content: center;
}
.pp-sub-title {
  font-size: 32px; font-weight: 700; font-family: var(--font-main);
  line-height: 1; color: #fff;
}
.pp-sub-price { display: flex; gap: 6px; align-items: flex-end; justify-content: center; }
.pp-sub-amount {
  font-size: 32px; font-weight: 700; font-family: var(--font-main);
  line-height: 1; color: #fff;
}
.pp-sub-period {
  font-size: 12px; font-weight: 500; font-family: var(--font-main);
  color: #d0d0d0; margin-bottom: 4px;
}
.pp-sub-charge {
  background: rgba(0,0,0,0.35); height: 28px; border-radius: 4px;
  display: flex; align-items: center; justify-content: center; padding: 0 12px;
  font-size: 11px; font-weight: 500; font-family: var(--font-main);
  color: #d0d0d0; white-space: nowrap; width: 100%;
}
.pp-sub-spacer { flex: 1; }
.pp-sub-btns { display: flex; flex-direction: column; gap: 8px; width: 100%; }
.pp-btn-grad {
  display: flex; align-items: center; justify-content: center;
  height: 38px; border-radius: 4px;
  background: linear-gradient(90deg, #f95bad, #ff0084);
  border: none; width: 100%; cursor: pointer;
  font-size: 14px; font-weight: 500; font-family: var(--font-main); color: #fff;
}
.pp-btn-grad:disabled { opacity: 0.6; cursor: not-allowed; }
.pp-btn-dark {
  display: flex; align-items: center; justify-content: center;
  height: 38px; border-radius: 4px;
  background: #121212; border: 1px solid #313131; width: 100%; cursor: pointer;
  font-size: 14px; font-weight: 500; font-family: var(--font-main); color: #fff;
}
.pp-sub-right { flex: 1; min-width: 0; }
.pp-feat-table { display: grid; grid-template-columns: 1fr 64px 76px; gap: 6px; }
.pp-feat-card {
  background: #252525; border: 1px solid #313131; border-radius: 4px;
  padding: 10px 12px; display: flex; gap: 10px; align-items: center;
  font-size: 12px; font-weight: 500; font-family: var(--font-main); color: #fff;
}
.pp-feat-ico {
  width: 26px; height: 26px; flex-shrink: 0;
  background: rgba(48,39,43,0.5); border-radius: 4px;
  display: flex; align-items: center; justify-content: center; font-size: 13px;
}
.pp-cmp-cell {
  background: #1e1e1e; border: 1px solid #313131; border-radius: 4px;
  display: flex; align-items: center; justify-content: center;
}
.pp-cmp-head { text-align: center; font-size: 12px; font-weight: 700; font-family: var(--font-main); color: #969696; }
.pp-cmp-head.premium { color: #f95bad; }
.pp-cmp-val { font-size: 12px; font-weight: 500; font-family: var(--font-main); color: #d0d0d0; }
@media (max-width: 768px) {
  .pp-sub { flex-direction: column; }
  .pp-sub-card { flex: none; width: 100%; }
  .pp-sub-right { flex-direction: column; }
}
`;

export function SubscriptionBlockStyles() {
  return <style dangerouslySetInnerHTML={{ __html: SUBSCRIPTION_CSS }} />;
}

export default function SubscriptionBlock() {
  const { t, lang } = useT();
  const { user, loading: authLoading, refreshProfile } = useAuth();
  const router = useRouter();
  const [catalog, setCatalog] = useState<{ products: BillingProduct[]; providers: PaymentProviderId[] } | null>(null);
  const [own, setOwn] = useState<OwnSubscription | null>(null);
  const [history, setHistory] = useState<PaymentSummary[]>([]);
  const [yearly, setYearly] = useState(false);
  const [selected, setSelected] = useState<BillingProduct | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pageError, setPageError] = useState<TKey | null>(null);

  const formatDate = useCallback((value: string) => new Date(value).toLocaleDateString(lang), [lang]);

  const loadOwn = useCallback(async () => {
    const [subscription, list] = await Promise.all([payments.getSubscription(), payments.list()]);
    setOwn(subscription);
    setHistory(list);
  }, []);

  useEffect(() => {
    payments.getCatalog().then(setCatalog).catch(() => setCatalog({ products: [], providers: [] }));
  }, []);

  useEffect(() => {
    if (authLoading || !user) return;
    loadOwn().catch(() => setPageError("pay.errorGeneric"));
  }, [authLoading, user, loadOwn]);

  // Ссылка #credits из попапа: блок появляется только после загрузки каталога.
  useEffect(() => {
    if (catalog && window.location.hash === "#credits") {
      document.getElementById("credits")?.scrollIntoView({ behavior: "smooth" });
    }
  }, [catalog]);

  const open = (product: BillingProduct) => {
    if (!user) {
      router.push("/login");
      return;
    }
    setSelected(product);
  };

  const cancelRenewal = async () => {
    const subscription = own?.subscription;
    if (!subscription) return;
    const until = new Date(subscription.expiresAt).toLocaleString(lang, { timeZoneName: "short" });
    // Перед отменой — дата окончания доступа и сгорание токенов (Internal Review, Part V, п. 9 и 12).
    const confirmText =
      `${t("pay.cancelRenewalConfirm")}\n\n` +
      `Your paid access remains available until ${until}. When paid access ends, all unused tokens, including add-on tokens, expire.`;
    if (!window.confirm(confirmText)) return;
    try {
      await payments.cancelAutoRenew();
      setNotice(
        `Your subscription will not renew. Your paid access remains available until ${until}, unless a separate refund or immediate termination applies. This does not affect your statutory rights.`,
      );
      await loadOwn();
    } catch (err) {
      setPageError(paymentErrorKey(err));
    }
  };

  const premiumProducts = catalog?.products.filter((p) => p.kind === "premium") ?? [];
  const purchasable = Boolean(catalog && catalog.providers.length > 0);
  const subscription = own?.subscription?.status === "active" ? own.subscription : null;
  const expiresSoon =
    subscription &&
    !subscription.autoRenew &&
    new Date(subscription.expiresAt).getTime() - Date.now() < EXPIRY_WARNING_DAYS * 24 * 60 * 60_000;
  const premiumManual = !subscription && user?.subscription === "paid";
  // Подписка уже активна, а профиль ещё «free» (вебхук пришёл позже) — обновляем
  // профиль, чтобы кнопка «Стать Premium» и лимиты переключились сразу.
  useEffect(() => {
    if (subscription && user?.subscription === "free") void refreshProfile();
  }, [subscription, user?.subscription, refreshProfile]);
  const blocked = own?.paymentsBlocked ?? false;
  // Переключатель «месяц / год» нужен, только когда есть и те, и другие тарифы.
  const hasBoth = premiumProducts.some(isYearly) && premiumProducts.some((p) => !isYearly(p));
  const visiblePlans = hasBoth ? premiumProducts.filter((p) => isYearly(p) === yearly) : premiumProducts;
  const periodText = (product: BillingProduct) =>
    isYearly(product) ? t("plan.perYear") : product.periodDays === 30 ? t("plan.perMonth") : t("pay.perDays", { days: product.periodDays ?? 0 });
  const buyDisabled = !purchasable || blocked;
  const buyLabel = user ? t("pay.buy") : t("pay.loginRequired");

  return (
    <div className="pay-root">
      <PaymentsStyles />

      {(subscription || premiumManual) && (
        <div className="pay-banner">
          <div>
            <div className="pay-banner-title">{t("pay.premiumActive")}</div>
            {subscription && (
              <div className={expiresSoon ? "pay-warning" : "pay-muted"}>
                {subscription.autoRenew
                  ? t("pay.renewsOn", { date: formatDate(subscription.expiresAt) })
                  : expiresSoon
                    ? t("pay.expiresSoon", { date: formatDate(subscription.expiresAt) })
                    : t("pay.premiumUntil", { date: formatDate(subscription.expiresAt) })}
              </div>
            )}
          </div>
          {subscription?.autoRenew && (
            <button className="pay-btn pay-btn-dark" onClick={cancelRenewal}>{t("pay.cancelRenewal")}</button>
          )}
        </div>
      )}
      {notice && <div className="pay-muted">{notice}</div>}
      {blocked && <div className="pay-error">{t("pay.errorBlocked")}</div>}
      {pageError && <div className="pay-error">{t(pageError)}</div>}
      {catalog && !purchasable && <div className="pay-muted">{t("pay.unavailable")}</div>}
      <div className="pay-muted">
        {TOKEN_RULES_TEXT} Failed image or video generations are not charged. Prices include applicable taxes. See the{" "}
        <a href="/legal/billing-refunds">Billing, Subscriptions, Cancellation and Refund Policy</a>. To withdraw from a
        contract where a statutory withdrawal right applies, use{" "}
        <a href="/legal/withdraw">Withdraw from contract</a> (this is separate from cancelling a renewal).
      </div>

      {/* Стили карточек — здесь: профиль не подключает SUBSCRIPTION_CSS */}
      <style dangerouslySetInnerHTML={{ __html: PLAN_CSS }} />
      <section>
        {hasBoth && (
          <div className="plan-toggle">
            <button type="button" aria-pressed={!yearly} onClick={() => setYearly(false)}>{t("plan.monthly")}</button>
            <button type="button" aria-pressed={yearly} onClick={() => setYearly(true)}>{t("plan.yearly")}</button>
          </div>
        )}
        <div className="plan-grid">
          {visiblePlans.map((product) => {
            // С автопродлением тот же тариф продлится сам, а на другой можно перейти.
            const current = Boolean(subscription?.autoRenew && subscription.productId === product.id);
            const credits = product.credits.toLocaleString(lang);
            return (
              <div className={`plan-card${product.isDefault ? " featured" : ""}`} key={product.id}>
                <div className="plan-name">{planTitle(product, t)}</div>
                <div className="plan-price">
                  {formatMoney(product.priceMinor, product.currency, lang)} <span>{periodText(product)}</span>
                </div>
                <div className="plan-tokens">
                  {product.credits > 0 &&
                    ((product.creditGrants ?? 1) > 1 || product.periodDays === 30
                      ? t("plan.tokensMonthly", { credits })
                      : t("pay.bonusCredits", { credits }))}
                </div>
                <button className="pay-btn" disabled={buyDisabled || current} onClick={() => open(product)}>
                  {current ? t("plan.current") : subscription?.autoRenew ? t("plan.switch") : buyLabel}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <div className="pp-sub">
        <div className="pp-sub-right">
          <div className="pp-feat-table">
            <div />
            <div className="pp-cmp-head">{t("profile.freePlan")}</div>
            <div className="pp-cmp-head premium">{t("profile.proPlan")}</div>
            {FEATURES.map((f) => (
              <React.Fragment key={f.labelKey}>
                <div className="pp-feat-card">
                  <div className="pp-feat-ico"><Icon name={f.icon} size={16} /></div>
                  {t(f.labelKey)}
                </div>
                <PlanCell value={f.free} />
                <PlanCell value={f.premium} />
              </React.Fragment>
            ))}
          </div>
          <div className="pay-muted" style={{ marginTop: 10 }}>{t("profile.planNote")}</div>
        </div>
      </div>

      {catalog && (
        <section id="credits">
          <h2 className="pay-h2">{t("pay.creditsTitle")}</h2>
          <div className="pay-muted">{t("pay.creditsSubtitle")}</div>
          <CreditPackGrid products={catalog.products} buyDisabled={buyDisabled} buyLabel={buyLabel} onBuy={open} />
        </section>
      )}

      {user && (
        <section>
          <h2 className="pay-h2">{t("pay.historyTitle")}</h2>
          {history.length === 0 ? (
            <div className="pay-muted">{t("pay.historyEmpty")}</div>
          ) : (
            <div className="pay-table-wrap">
              <table className="pay-table">
                <tbody>
                  {history.map((payment) => (
                    <tr key={payment.id}>
                      <td>{formatDate(payment.createdAt)}</td>
                      <td>{payment.productTitle}</td>
                      <td>{formatMoney(payment.amountMinor, payment.currency, lang)}</td>
                      <td>{t(`pay.status.${payment.status}` as TKey)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {selected && catalog && (
        <CheckoutModal product={selected}
          providers={catalog.providers}
          replacesRenewal={Boolean(subscription?.autoRenew)}
          onClose={() => setSelected(null)} />
      )}
    </div>
  );
}
