"use client";

/**
 * @file tokens/page.tsx
 * @description Покупка кредитов (токенов): открывается кликом по счётчику в
 * хедере. Баланс, стартовый бонус, пакеты из каталога админки с заранее
 * выбранным пакетом по умолчанию и оплата через CoinGate/UpGate. Ниже — на что
 * тратятся кредиты (цены из админки, GET /billing/prices) и частые вопросы.
 * Пока в админке не выбран пакет по умолчанию — вместо пакетов сообщение об этом.
 */

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "../../context/auth";
import { useT } from "../../context/language";
import { billing, payments, WALLET_CHANGED_EVENT, type BillingProduct, type PaymentProviderId, type PriceItems } from "../../lib/api";
import type { TKey } from "../../lib/i18n";
import { rememberReturnTo } from "../../lib/returnTo";
import { CheckoutModal, CreditPackGrid, PaymentsStyles, TOKEN_RULES_TEXT } from "../components/CreditPacks";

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
.tok-bonus { display: flex; flex-wrap: wrap; gap: 12px 16px; align-items: center; justify-content: space-between;
  padding: 16px 18px; border-radius: 4px; border: 1px solid #313131; background: #161616; }
.tok-bonus-main { display: flex; gap: 12px; align-items: flex-start; flex: 1; min-width: 240px; }
.tok-bonus-ico { width: 36px; height: 36px; border-radius: 8px; background: rgba(249,91,173,0.12); color: #f95bad;
  display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.tok-bonus-title { font-size: 15px; font-weight: 700; margin-bottom: 4px; }
.tok-bonus-cta { display: inline-flex; align-items: center; min-height: 36px; padding: 0 16px; border-radius: 4px;
  background: linear-gradient(90deg, #f95bad, #ff0084); color: #fff; font-size: 13px; font-weight: 600; text-decoration: none; white-space: nowrap; }
.tok-costs { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 8px; margin-top: 12px; }
.tok-cost { display: flex; gap: 12px; padding: 14px; border: 1px solid #252525; border-radius: 4px; background: #141414; }
.tok-cost-ico { width: 36px; height: 36px; border-radius: 8px; background: #1e1e1e; border: 1px solid #2a2a2a; color: #f95bad;
  display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.tok-cost-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.tok-cost-head { display: flex; gap: 8px; align-items: baseline; justify-content: space-between; }
.tok-cost-name { font-size: 14px; font-weight: 700; }
.tok-cost-price { font-size: 14px; font-weight: 700; color: #f95bad; white-space: nowrap; }
.tok-cost-unit { font-size: 11px; color: #969696; font-weight: 500; }
.tok-cost-note { font-size: 11px; color: #c1f0aa; line-height: 1.4; }
.tok-faq { display: flex; flex-direction: column; margin-top: 8px; }
.tok-faq details { border-bottom: 1px solid #252525; }
.tok-faq summary { cursor: pointer; list-style: none; padding: 14px 0; font-size: 14px; font-weight: 600;
  display: flex; justify-content: space-between; gap: 12px; }
.tok-faq summary::-webkit-details-marker { display: none; }
.tok-faq summary::after { content: "+"; color: #969696; font-weight: 400; font-size: 18px; line-height: 1; }
.tok-faq details[open] summary::after { content: "−"; }
.tok-faq-a { padding: 0 0 14px; font-size: 13px; color: #bdbdbd; line-height: 1.6; }
@media (max-width: 768px) { .tok-page { padding: 16px; } .tok-balance-value { font-size: 26px; } }
`;

const ICONS: Record<"chat" | "mic" | "voice" | "image" | "video", React.ReactNode> = {
  chat: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />,
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </>
  ),
  voice: <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" />,
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="2" />
      <path d="M21 16l-5-5-9 9" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="6" width="13" height="12" rx="2" />
      <path d="M16 10l5-3v10l-5-3z" />
    </>
  ),
};

function CostIcon({ name }: { name: keyof typeof ICONS }) {
  return (
    <div className="tok-cost-ico" aria-hidden>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {ICONS[name]}
      </svg>
    </div>
  );
}

/** Минимум и максимум цены: цена по умолчанию и цены отдельных моделей. */
function priceRange(base: number, models: Record<string, number>): [number, number] {
  const all = [base, ...Object.values(models)];
  return [Math.min(...all), Math.max(...all)];
}

/** На что тратятся кредиты: карточки с ценами действий из админки. */
function TokenCosts({ prices }: { prices: PriceItems }) {
  const { t, lang } = useT();
  const fmt = (n: number) => n.toLocaleString(lang);
  const price = (n: number) => (n === 0 ? t("tokens.costFree") : t("tokens.costUnit", { credits: fmt(n) }));
  const range = ([min, max]: [number, number]) =>
    min === max ? price(min) : t("tokens.costRange", { min: fmt(min), max: fmt(max) });

  const items: { icon: keyof typeof ICONS; name: TKey; desc: TKey; value: string; unit?: string; note?: string }[] = [
    {
      icon: "chat",
      name: "tokens.costChat",
      desc: "tokens.costChatDesc",
      value: price(prices.chat_message),
      note: prices.chat_greeting === 0 ? t("tokens.costChatGreetingFree") : undefined,
    },
    { icon: "mic", name: "tokens.costVoiceIn", desc: "tokens.costVoiceInDesc", value: price(prices.stt_message) },
    {
      icon: "voice",
      name: "tokens.costVoiceOut",
      desc: "tokens.costVoiceOutDesc",
      value: price(prices.tts_per_1k_chars),
      unit: prices.tts_per_1k_chars > 0 ? t("tokens.costPer1k") : undefined,
    },
    {
      icon: "image",
      name: "tokens.costImage",
      desc: "tokens.costImageDesc",
      value: range(priceRange(prices.image, prices.image_models)),
      note: prices.image_hires_extra > 0 ? t("tokens.costHires", { credits: fmt(prices.image_hires_extra) }) : undefined,
    },
    { icon: "video", name: "tokens.costVideo", desc: "tokens.costVideoDesc", value: range(priceRange(prices.video, prices.video_models)) },
  ];

  return (
    <section>
      <h2 className="pay-h2">{t("tokens.costsTitle")}</h2>
      <div className="pay-muted">{t("tokens.costsSubtitle")}</div>
      <div className="tok-costs">
        {items.map((item) => (
          <div className="tok-cost" key={item.name}>
            <CostIcon name={item.icon} />
            <div className="tok-cost-body">
              <div className="tok-cost-head">
                <span className="tok-cost-name">{t(item.name)}</span>
                <span className="tok-cost-price">
                  {item.value}
                  {item.unit && <span className="tok-cost-unit"> {item.unit}</span>}
                </span>
              </div>
              <div className="pay-muted">{t(item.desc)}</div>
              {item.note && <div className="tok-cost-note">{item.note}</div>}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

const FAQ: [TKey, TKey][] = [
  ["tokens.faqWhenQ", "tokens.faqWhenA"],
  ["tokens.faqExpireQ", "tokens.faqExpireA"],
  ["tokens.faqFailQ", "tokens.faqFailA"],
  ["tokens.faqTelegramQ", "tokens.faqTelegramA"],
  ["tokens.faqPremiumQ", "tokens.faqPremiumA"],
];

export default function TokensPage() {
  const { t, lang } = useT();
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const [catalog, setCatalog] = useState<{ products: BillingProduct[]; providers: PaymentProviderId[] } | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [selected, setSelected] = useState<BillingProduct | null>(null);
  const [pricing, setPricing] = useState<{ items: PriceItems; welcomeBonus: number } | null>(null);

  useEffect(() => {
    billing
      .getPrices()
      .then(({ items, welcomeBonus }) => setPricing({ items, welcomeBonus }))
      .catch(() => undefined);
  }, []);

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
      rememberReturnTo();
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

        {pricing && pricing.welcomeBonus > 0 && !authLoading && (
          <div className="tok-bonus">
            <div className="tok-bonus-main">
              <div className="tok-bonus-ico" aria-hidden>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="8" width="18" height="5" rx="1" />
                  <path d="M5 13v8h14v-8M12 8v13M12 8S10.5 3 8 3.5 7 8 12 8zm0 0s1.5-5 4-4.5S17 8 12 8z" />
                </svg>
              </div>
              <div>
                <div className="tok-bonus-title">{t("tokens.bonusTitle", { credits: pricing.welcomeBonus.toLocaleString(lang) })}</div>
                <div className="pay-muted">
                  {t(user ? "tokens.bonusUser" : "tokens.bonusGuest", { credits: pricing.welcomeBonus.toLocaleString(lang) })}
                </div>
              </div>
            </div>
            {!user && (
              <Link href="/register" className="tok-bonus-cta" onClick={() => rememberReturnTo()}>
                {t("tokens.bonusCta")}
              </Link>
            )}
          </div>
        )}

        <section>
          <h2 className="pay-h2">{t("tokens.choosePack")}</h2>
          <div className="pay-muted">{t("pay.creditsSubtitle")}</div>
          <div className="pay-muted" style={{ marginTop: 6 }}>
            {TOKEN_RULES_TEXT} Failed image or video generations are not charged. Prices include applicable taxes.{" "}
            <a href="/legal/billing-refunds" style={{ color: "#f95bad" }}>Billing &amp; Refunds</a>
          </div>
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
              prices={pricing?.items}
            />
          )}
        </section>

        {pricing && <TokenCosts prices={pricing.items} />}

        <section>
          <h2 className="pay-h2">{t("tokens.faqTitle")}</h2>
          <div className="tok-faq">
            {FAQ.map(([q, a]) => (
              <details key={q}>
                <summary>{t(q)}</summary>
                <div className="tok-faq-a">{t(a)}</div>
              </details>
            ))}
          </div>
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
