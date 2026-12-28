"use client";

/**
 * @file CreditPacks.tsx
 * @description Пакеты кредитов (токенов) из каталога админки: сетка с заранее
 * выбранным пакетом «по умолчанию» и окно оплаты. Используется страницей
 * покупки токенов (/tokens) и блоком подписки (/subscription, профиль).
 * Пока в админке не отмечен продающийся пакет по умолчанию, вместо сетки —
 * сообщение, что пакет не выбран.
 */

import React, { useEffect, useMemo, useState } from "react";
import { useT } from "../../context/language";
import type { TKey } from "../../lib/i18n";
import { ApiError, payments, type BillingProduct, type PaymentProviderId, type PriceItems } from "../../lib/api";

export const METHOD_LABELS: Record<PaymentProviderId, TKey> = {
  upgate: "pay.methodUpgate",
  coingate: "pay.methodCoingate",
  nowpayments: "pay.methodNowpayments",
};

const ERROR_KEYS: Record<string, TKey> = {
  PAYMENTS_BLOCKED: "pay.errorBlocked",
  PAYMENTS_ADULT_ONLY: "pay.errorAdult",
  PAYMENTS_DEMO_USER: "pay.errorDemo",
  SUBSCRIPTION_ACTIVE: "pay.errorSubscriptionActive",
  TOO_MANY_CHECKOUTS: "pay.errorTooMany",
  PAYMENT_METHOD_UNAVAILABLE: "pay.errorMethod",
};

export function paymentErrorKey(err: unknown): TKey {
  if (err instanceof ApiError) {
    if (err.status === 429) return "pay.errorTooMany";
    const code = err.body?.error;
    if (typeof code === "string" && ERROR_KEYS[code]) return ERROR_KEYS[code];
  }
  return "pay.errorGeneric";
}

type Translate = (key: TKey, vars?: Record<string, string | number>) => string;

/** Тариф из готового набора: «pro_year» → план «pro». */
export function planOf(product: BillingProduct): "basic" | "pro" | "ultra" | null {
  const plan = product.code?.match(/^(basic|pro|ultra)_(?:month|year)$/)?.[1];
  return (plan as "basic" | "pro" | "ultra" | undefined) ?? null;
}

/** Название тарифа на языке интерфейса; у созданных вручную — как в админке. */
export function planTitle(product: BillingProduct, t: Translate): string {
  const plan = planOf(product);
  return plan ? t(`plan.${plan}`) : product.title;
}

export function isYearly(product: BillingProduct): boolean {
  return (product.periodDays ?? 0) >= 360;
}

export function formatMoney(minor: number, currency: string, lang: string): string {
  return new Intl.NumberFormat(lang, { style: "currency", currency }).format(minor / 100);
}

/** Стили оплаты. Профиль не подключает SUBSCRIPTION_CSS, поэтому они отдельно. */
export const PAYMENTS_CSS = `
.pay-root { display: flex; flex-direction: column; gap: 24px; font-family: var(--font-main); color: #fff; }
.pay-banner { border: 1px solid #313131; border-radius: 4px; background: #1e1e1e; padding: 12px 16px;
  display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; font-size: 13px; }
.pay-banner-title { font-weight: 700; margin-bottom: 4px; }
.pay-muted { color: #969696; font-size: 12px; line-height: 1.5; }
.pay-warning { color: #f0b429; }
.pay-error { color: #e36466; font-size: 12px; line-height: 1.5; }
.pay-h2 { font-size: 18px; font-weight: 700; margin: 0 0 4px; }
.pay-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 8px; margin-top: 12px; }
.pay-pack { position: relative; background: #1e1e1e; border: 1px solid #313131; border-radius: 4px; padding: 14px;
  display: flex; flex-direction: column; gap: 6px; cursor: pointer; text-align: left; color: #fff;
  font-family: var(--font-main); transition: border-color 0.15s, background 0.15s, box-shadow 0.15s; }
.pay-pack:hover { border-color: rgba(249,91,173,0.6); }
.pay-pack:focus-visible { outline: 2px solid #f95bad; outline-offset: 2px; }
.pay-pack.selected { background: rgba(249,91,173,0.12); border-color: #f95bad; box-shadow: 0 0 12px rgba(249,91,173,0.25); }
.pay-pack-name { font-size: 14px; font-weight: 700; }
.pay-pack-price { font-size: 20px; font-weight: 700; }
.pay-pack-unit { font-size: 11px; color: #969696; }
.pay-pack-estimate { font-size: 11px; color: #bdbdbd; line-height: 1.4; }
.pay-pack-badge { position: absolute; top: -9px; right: 10px; background: #f95bad; color: #fff; font-size: 10px;
  font-weight: 700; padding: 2px 8px; border-radius: 999px; text-transform: uppercase; letter-spacing: 0.02em; }
.pay-pack-check { position: absolute; top: 12px; right: 12px; width: 18px; height: 18px; border-radius: 50%;
  border: 1px solid #555; display: flex; align-items: center; justify-content: center; }
.pay-pack.selected .pay-pack-check { border-color: #f95bad; background: #f95bad; }
.pay-summary { margin-top: 16px; display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between;
  border: 1px solid #313131; border-radius: 4px; background: #161616; padding: 12px 16px; }
.pay-summary-text { font-size: 14px; }
.pay-summary .pay-btn { min-width: 180px; }
.pay-empty { border: 1px dashed #3a3a3a; border-radius: 4px; padding: 20px; text-align: center; display: flex;
  flex-direction: column; gap: 6px; margin-top: 12px; }
.pay-empty-title { font-size: 15px; font-weight: 700; }
.pay-plan { width: 100%; display: flex; flex-direction: column; gap: 8px; }
.pay-btn { display: flex; align-items: center; justify-content: center; min-height: 38px; padding: 0 12px; border-radius: 4px;
  border: none; cursor: pointer; font: 500 14px var(--font-main); color: #fff;
  background: linear-gradient(90deg, #f95bad, #ff0084); }
.pay-btn:disabled { opacity: 0.6; cursor: not-allowed; }
.pay-btn-dark { background: #121212; border: 1px solid #313131; }
.pay-table-wrap { overflow-x: auto; margin-top: 12px; }
.pay-table { width: 100%; border-collapse: collapse; font-size: 12px; min-width: 480px; }
.pay-table th { text-align: left; color: #969696; font-weight: 500; padding: 6px 8px; border-bottom: 1px solid #313131; }
.pay-table td { padding: 8px; border-bottom: 1px solid #252525; }
.pay-modal-bg { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center;
  background: rgba(0,0,0,0.7); padding: 16px; }
.pay-modal { width: 100%; max-width: 420px; max-height: 100%; overflow-y: auto; background: #1a1a1a; border: 1px solid #313131;
  border-radius: 8px; padding: 20px; display: flex; flex-direction: column; gap: 12px; }
.pay-method { display: flex; gap: 8px; align-items: center; padding: 10px; border: 1px solid #313131; border-radius: 4px;
  font-size: 13px; cursor: pointer; }
.pay-terms { display: flex; gap: 8px; align-items: flex-start; font-size: 12px; line-height: 1.5; color: #d0d0d0; cursor: pointer; }
.pay-terms input { margin-top: 3px; flex-shrink: 0; }
.pay-terms a, .pay-muted a, .pay-order a { color: #f95bad; text-decoration: none; }
.pay-order { margin: 0; padding: 10px 12px 10px 26px; background: #121212; border: 1px solid #313131; border-radius: 4px;
  font-size: 12px; line-height: 1.55; color: #d0d0d0; display: flex; flex-direction: column; gap: 4px; }
.pay-order b { color: #fff; font-weight: 600; }
`;

export function PaymentsStyles() {
  return <style dangerouslySetInnerHTML={{ __html: PAYMENTS_CSS }} />;
}

/** Правила токенов (Internal Review, Part V, п. 12) — показываются до оплаты. */
export const TOKEN_RULES_TEXT =
  "Tokens accumulate while your subscription is active. All unused tokens, including add-on tokens, expire when your paid subscription ends. An active subscription is required to use purchased tokens.";

function addDays(days: number): Date {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

/**
 * Окно оплаты: способ оплаты, сводка заказа перед оплатой, согласия, переход к провайдеру
 * (Internal Review, Part V, п. 6–7). Галочки не отмечены заранее; кнопка однозначно
 * обозначает обязанность заплатить («Pay $X» / «Subscribe and pay $X»).
 */
export function CheckoutModal({
  product,
  providers,
  replacesRenewal = false,
  onClose,
}: {
  product: BillingProduct;
  providers: PaymentProviderId[];
  /** Сейчас автопродлевается другой тариф: оплата отключит его продление. */
  replacesRenewal?: boolean;
  onClose: () => void;
}) {
  const { t, lang } = useT();
  const [method, setMethod] = useState<PaymentProviderId | null>(providers.length === 1 ? providers[0] : null);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [earlyPerformance, setEarlyPerformance] = useState(false);
  const [recurringAuthorized, setRecurringAuthorized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TKey | null>(null);

  const isPremium = product.kind === "premium";
  // Автопродление — только карточная подписка; крипто-оплата Premium разовая.
  const recurring = isPremium && method === "upgate";
  const price = formatMoney(product.priceMinor, product.currency, lang);
  const days = product.periodDays ?? 0;
  const grants = product.creditGrants ?? 1;
  const tokens = product.credits.toLocaleString(lang);
  const tokensText = grants > 1 ? `${tokens} tokens every 30 days, ${grants} times` : `${tokens} tokens`;
  const renewalDate = days > 0 ? addDays(days) : null;
  const ready = !!method && termsAccepted && earlyPerformance && (!recurring || recurringAuthorized);

  const pay = async () => {
    if (!ready || !method) return;
    setBusy(true);
    setError(null);
    try {
      const { redirectUrl } = await payments.checkout(product.id, method, { authorizeRecurring: recurring });
      window.location.assign(redirectUrl);
    } catch (err) {
      setError(paymentErrorKey(err));
      setBusy(false);
    }
  };

  return (
    <div className="pay-modal-bg" onClick={() => !busy && onClose()}>
      <div className="pay-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h2 className="pay-h2">{t("pay.checkoutTitle")}</h2>

        <div className="pay-muted">{t("pay.method")}</div>
        {providers.map((provider) => (
          <label className="pay-method" key={provider}>
            <input type="radio" name="pay-method" checked={method === provider} onChange={() => setMethod(provider)} />
            {t(METHOD_LABELS[provider])}
          </label>
        ))}

        <ul className="pay-order">
          <li>
            <b>Product:</b>{" "}
            {isPremium ? `${planTitle(product, t)}${planOf(product) ? (isYearly(product) ? ", annual" : ", monthly") : ""}` : `${product.credits.toLocaleString(lang)} tokens (add-on pack)`}
            {isPremium && product.credits > 0 ? ` — includes ${tokensText}` : ""}
          </li>
          <li>
            <b>Tokens:</b> {TOKEN_RULES_TEXT} Failed image or video generations are not charged.
          </li>
          <li>
            <b>Total today:</b> {price}, including applicable taxes.
          </li>
          <li>
            <b>Access:</b>{" "}
            {isPremium
              ? `Starts once the payment is confirmed; paid period ${days} days${renewalDate ? `, until ${renewalDate.toLocaleDateString(lang)}` : ""}.`
              : "Tokens are added once the payment is confirmed."}
          </li>
          {isPremium && method && (
            <li>
              <b>Renewal:</b>{" "}
              {recurring && renewalDate
                ? `Then ${price} every ${days} days, starting ${renewalDate.toLocaleString(lang, { timeZoneName: "short" })}, until cancelled.`
                : "Paid once. No automatic renewal."}
            </li>
          )}
          {isPremium && replacesRenewal && (
            <li>
              <b>Plan change:</b> Your current plan stops renewing once this payment is confirmed. Its remaining paid
              days are added to the new period and its tokens stay on your balance.
            </li>
          )}
          {isPremium && (
            <li>
              <b>Cancellation:</b> Cancel future renewals in Account &gt; Billing or at support@virtflirt.ai.
            </li>
          )}
          <li>
            <b>Seller:</b> V.L. CINTARA LIMITED (Cyprus, HE 499710). Payment is processed by a third-party payment
            provider{method ? ` (${t(METHOD_LABELS[method]).toLowerCase()})` : ""}, whose terms and privacy notice apply
            to the payment.
          </li>
        </ul>

        <label className="pay-terms">
          <input type="checkbox" checked={termsAccepted} onChange={(e) => setTermsAccepted(e.target.checked)} />
          <span>
            I confirm that I am 18 or older and agree to the{" "}
            <a href="/legal/terms-of-service" target="_blank" rel="noreferrer">Terms of Service</a> and the{" "}
            <a href="/legal/billing-refunds" target="_blank" rel="noreferrer">Billing, Subscriptions, Cancellation and Refund Policy</a>.
          </span>
        </label>
        <label className="pay-terms">
          <input type="checkbox" checked={earlyPerformance} onChange={(e) => setEarlyPerformance(e.target.checked)} />
          <span>
            I expressly request that VirtFlirt begin providing the service before the end of my 14-day withdrawal
            period. If I withdraw during that period, I understand that I may have to pay a proportionate amount for the
            service already supplied, where permitted by applicable law.
          </span>
        </label>
        {recurring && (
          <label className="pay-terms">
            <input type="checkbox" checked={recurringAuthorized} onChange={(e) => setRecurringAuthorized(e.target.checked)} />
            <span>I authorise recurring charges on the price and schedule shown above until I cancel.</span>
          </label>
        )}

        {error && <div className="pay-error">{t(error)}</div>}

        <button className="pay-btn" disabled={busy || !ready} onClick={pay}>
          {busy ? t("pay.redirecting") : recurring ? `Subscribe and pay ${price}` : `Pay ${price}`}
        </button>
        <button className="pay-btn pay-btn-dark" disabled={busy} onClick={onClose}>
          {t("pay.cancel")}
        </button>
        <div className="pay-muted">
          Withdrawal rights: see <a href="/legal/withdraw" target="_blank" rel="noreferrer">Withdraw from contract</a>.
        </div>
      </div>
    </div>
  );
}

/** Продающийся пакет кредитов по умолчанию; без него витрина пакетов не показывается. */
export function defaultCreditPack(products: BillingProduct[]): BillingProduct | null {
  return products.find((p) => p.kind === "credits" && p.isDefault) ?? null;
}

/**
 * Сетка пакетов кредитов. Заранее выбран пакет по умолчанию из админки; нет
 * его — сообщение вместо сетки. Покупка — через onBuy(выбранный пакет).
 */
export function CreditPackGrid({
  products,
  buyDisabled,
  buyLabel,
  onBuy,
  prices,
}: {
  /** Активные продукты каталога (витрина отдаёт только продающиеся). */
  products: BillingProduct[];
  buyDisabled: boolean;
  buyLabel: string;
  onBuy: (product: BillingProduct) => void;
  /** Цены действий: если переданы, у пакета показывается, на сколько его хватит. */
  prices?: PriceItems | null;
}) {
  const { t, lang } = useT();
  const packs = useMemo(() => products.filter((p) => p.kind === "credits" && p.credits > 0), [products]);
  const fallback = defaultCreditPack(packs);
  const [selectedId, setSelectedId] = useState<string | null>(fallback?.id ?? null);

  // Каталог пришёл/обновился: выбранный пакет должен существовать, иначе — пакет по умолчанию.
  useEffect(() => {
    if (!packs.some((p) => p.id === selectedId)) setSelectedId(fallback?.id ?? null);
  }, [packs, fallback, selectedId]);

  if (!fallback) {
    return (
      <div className="pay-empty" role="status">
        <div className="pay-empty-title">{t("tokens.notConfiguredTitle")}</div>
        <div className="pay-muted">{t("tokens.notConfiguredText")}</div>
      </div>
    );
  }

  // «Выгодно» — у пакета с самой низкой ценой кредита (если пакетов больше одного и цены в одной валюте).
  const sameCurrency = packs.every((p) => p.currency === packs[0].currency);
  const unitPrice = (p: BillingProduct) => p.priceMinor / p.credits;
  const best = packs.length > 1 && sameCurrency ? packs.reduce((a, b) => (unitPrice(b) < unitPrice(a) ? b : a)) : null;
  const selected = packs.find((p) => p.id === selectedId) ?? fallback;

  return (
    <>
      <div className="pay-grid" role="radiogroup" aria-label={t("pay.creditsTitle")}>
        {packs.map((product) => {
          const isSelected = product.id === selected.id;
          return (
            <button
              type="button"
              role="radio"
              aria-checked={isSelected}
              className={`pay-pack${isSelected ? " selected" : ""}`}
              key={product.id}
              onClick={() => setSelectedId(product.id)}
            >
              {best?.id === product.id && <span className="pay-pack-badge">{t("tokens.bestValue")}</span>}
              <span className="pay-pack-check" aria-hidden="true">
                {isSelected && (
                  <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                    <path d="M2.5 6.2l2.3 2.3 4.7-4.9" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </span>
              <span className="pay-pack-name">{t("pay.creditsAmount", { credits: product.credits.toLocaleString(lang) })}</span>
              <span className="pay-pack-price">{formatMoney(product.priceMinor, product.currency, lang)}</span>
              <span className="pay-pack-unit">
                {t("tokens.perHundred", { price: formatMoney(Math.round((product.priceMinor * 100) / product.credits), product.currency, lang) })}
              </span>
              {prices && prices.chat_message > 0 && prices.image > 0 && (
                <span className="pay-pack-estimate">
                  {t("tokens.packEstimate", {
                    messages: Math.floor(product.credits / prices.chat_message).toLocaleString(lang),
                    images: Math.floor(product.credits / prices.image).toLocaleString(lang),
                  })}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="pay-summary">
        <div className="pay-summary-text">
          {t("tokens.selected")}{" "}
          <b>{t("pay.creditsAmount", { credits: selected.credits.toLocaleString(lang) })}</b>
          {" — "}
          <b>{formatMoney(selected.priceMinor, selected.currency, lang)}</b>
        </div>
        <button className="pay-btn" disabled={buyDisabled} onClick={() => onBuy(selected)}>
          {buyLabel}
        </button>
      </div>
    </>
  );
}
