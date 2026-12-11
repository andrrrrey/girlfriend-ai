/**
 * @file nowpayments.provider.ts
 * @description Адаптер NOWPayments: разовые крипто-платежи через хостовую страницу инвойса.
 *
 * Покупатель уходит на invoice_url, сам выбирает монету и платит. IPN подписан
 * HMAC-SHA512 секретом из кабинета (Settings → Payments → IPN), поэтому статус
 * берётся из подписанного тела. Сверка (fetchState) ищет платежи инвойса через
 * GET /v1/payment, а он требует JWT: без email и пароля аккаунта сверка выключена.
 *
 * Возвраты выполняются в кабинете NOWPayments; здесь обрабатывается только статус refunded.
 */

import { Injectable } from "@nestjs/common";
import type { Payment } from "@prisma/client";
import { createHmac, timingSafeEqual } from "node:crypto";
import { PrismaService } from "../../prisma.service";
import { fromMinor, toMinor } from "../money";
import {
  WebhookRejectedError,
  type CheckoutInput,
  type CheckoutResult,
  type NormalizedEvent,
  type PaymentProvider,
  type RawWebhook,
} from "../payment-provider";
import { ProviderConfigService, type ProviderMode } from "../provider-config.service";

const API_BASE: Record<ProviderMode, string> = {
  live: "https://api.nowpayments.io/v1",
  sandbox: "https://api-sandbox.nowpayments.io/v1",
};

const REQUEST_TIMEOUT_MS = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNATURE_HEADER = "x-nowpayments-sig";

/** Статусы, которые админ может имитировать в sandbox. */
export const TEST_IPN_STATUSES = ["finished", "partially_paid", "failed", "expired"] as const;
export type TestIpnStatus = (typeof TEST_IPN_STATUSES)[number];

/** Поля платежа из IPN и из GET /v1/payment. */
export interface NowPayment {
  payment_id: number | string;
  parent_payment_id?: number | string | null;
  invoice_id?: number | string | null;
  payment_status: string;
  order_id?: string | null;
  price_amount?: number | string;
  price_currency?: string;
  actually_paid?: number | string;
  pay_currency?: string;
}

/** Ключи объекта сортируются рекурсивно, как в примере подписи из документации. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** Подпись IPN: HMAC-SHA512 от JSON с отсортированными ключами. Экспортирована для тестов. */
export function signIpn(body: unknown, secret: string): string {
  return createHmac("sha512", secret.trim()).update(JSON.stringify(sortKeys(body))).digest("hex");
}

/**
 * Статус платежа в события. Деньги выдаются один раз на инвойс:
 * в одном инвойсе покупатель может начать несколько платежей.
 * Экспортирована для тестов.
 */
export function paymentToEvents(np: NowPayment, paymentId: string, invoiceId: string): NormalizedEvent[] {
  const base = { paymentId, externalPaymentId: invoiceId };
  const key = (suffix: string) => `${np.payment_id}:${suffix}`;
  const invoiceKey = (suffix: string) => `invoice:${invoiceId}:${suffix}`;

  // Повторный депозит после истечения: сумма и монета не проверены, решает админ.
  if (np.parent_payment_id) {
    return [{
      ...base,
      eventKey: key("repeated_deposit"),
      kind: "fraud_alert",
      reviewReason: `NOWPayments: повторный депозит ${np.payment_id} (${np.actually_paid ?? "?"} ${np.pay_currency ?? ""}), обработать вручную`,
    }];
  }

  const paid = (): NormalizedEvent => ({
    ...base,
    eventKey: invoiceKey("paid"),
    kind: "paid",
    externalTransactionId: invoiceKey("paid"),
    amountMinor: np.price_amount === undefined ? undefined : toMinor(String(np.price_amount)) ?? undefined,
    currency: np.price_currency?.toUpperCase(),
  });

  switch (np.payment_status) {
    case "waiting":
    case "confirming":
    case "confirmed":
    case "sending":
      return [{ ...base, eventKey: key(np.payment_status), kind: "pending" }];
    case "partially_paid":
      // Документация не советует выдавать товар при недоплате; доплата придёт новым статусом.
      return [{
        ...base,
        eventKey: key("partially_paid"),
        kind: "fraud_alert",
        reviewReason: `Недоплата NOWPayments: получено ${np.actually_paid ?? "?"} ${np.pay_currency ?? ""}`,
      }];
    case "finished":
      return [paid()];
    case "failed":
      return [{ ...base, eventKey: key("failed"), kind: "failed" }];
    case "expired":
      return [{ ...base, eventKey: key("expired"), kind: "expired" }];
    case "refunded":
      // Без суммы: FulfillmentService вернёт весь остаток.
      return [paid(), { ...base, eventKey: key("refunded"), kind: "refund", externalTransactionId: key("refunded") }];
    default:
      return [];
  }
}

@Injectable()
export class NowPaymentsProvider implements PaymentProvider {
  readonly id = "nowpayments" as const;
  readonly requiredSecrets = ["NOWPAYMENTS_API_KEY", "NOWPAYMENTS_IPN_SECRET"];
  /** Нужны только для сверки: список платежей инвойса отдаётся по JWT. */
  readonly optionalSecrets = ["NOWPAYMENTS_EMAIL", "NOWPAYMENTS_PASSWORD"];

  constructor(
    private readonly prisma: PrismaService,
    private readonly configs: ProviderConfigService,
  ) {}

  async createCheckout({ payment, returnUrl, webhookUrl }: CheckoutInput): Promise<CheckoutResult> {
    const invoice = await this.request<{ id?: number | string; invoice_url?: string }>("POST", "/invoice", {
      price_amount: Number(fromMinor(payment.amountMinor)),
      price_currency: payment.currency.toLowerCase(),
      order_id: payment.id,
      // Нейтральное описание: его видит покупатель и комплаенс провайдера.
      order_description: "Digital services",
      ipn_callback_url: webhookUrl,
      success_url: returnUrl,
      cancel_url: returnUrl,
    });
    if (!invoice.id || !invoice.invoice_url) throw new Error("NOWPayments returned an invoice without id or invoice_url");
    return { externalId: String(invoice.id), redirectUrl: invoice.invoice_url };
  }

  async parseWebhook({ rawBody, headers }: RawWebhook): Promise<NormalizedEvent[]> {
    const signature = headers[SIGNATURE_HEADER];
    if (typeof signature !== "string" || !/^[0-9a-f]{128}$/i.test(signature)) {
      throw new WebhookRejectedError("missing or malformed signature");
    }
    let body: NowPayment;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      throw new WebhookRejectedError("body is not JSON");
    }

    const { secrets } = await this.configs.load(this.id);
    const secret = secrets.NOWPAYMENTS_IPN_SECRET;
    if (!secret) throw new Error("NOWPayments IPN secret is not configured");
    const expected = Buffer.from(signIpn(body, secret), "hex");
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) throw new WebhookRejectedError("signature mismatch");

    const orderId = body?.order_id;
    if (typeof orderId !== "string" || !UUID.test(orderId) || typeof body.payment_status !== "string" || !body.payment_id) {
      throw new WebhookRejectedError("missing or malformed fields");
    }
    const payment = await this.prisma.payment.findFirst({ where: { id: orderId, provider: this.id } });
    if (!payment) throw new WebhookRejectedError("unknown order");
    // Ошибка, а не отказ: инвойс создан, но checkout ещё не сохранил его id. Ответ 503 вызовет повтор.
    if (!payment.externalId) throw new Error(`payment ${payment.id} is not saved yet`);
    if (body.invoice_id != null && String(body.invoice_id) !== payment.externalId) {
      throw new WebhookRejectedError("invoice id mismatch");
    }
    return paymentToEvents(body, payment.id, payment.externalId);
  }

  async fetchState(payment: Payment): Promise<NormalizedEvent[]> {
    if (!payment.externalId) return [];
    const jwt = await this.authenticate();
    if (!jwt) return [];
    const invoiceId = payment.externalId;
    const list = await this.request<{ data?: NowPayment[] }>(
      "GET",
      `/payment/?invoiceId=${encodeURIComponent(invoiceId)}&limit=100&page=0&sortBy=created_at&orderBy=asc`,
      undefined,
      jwt,
    );
    return (list.data ?? [])
      .filter((np) => np.order_id == null || np.order_id === payment.id)
      .flatMap((np) => paymentToEvents(np, payment.id, invoiceId));
  }

  /**
   * Подписанное IPN для имитации оплаты из админки. Только в sandbox: в песочнице
   * NOWPayments нет тестовых монет, а в боевом режиме поддельная оплата выдала бы товар.
   */
  async buildTestIpn(payment: Payment, status: TestIpnStatus): Promise<{ body: string; signature: string }> {
    const { mode, secrets } = await this.configs.load(this.id);
    if (mode !== "sandbox") throw new Error("Имитация оплаты доступна только в режиме sandbox");
    if (payment.provider !== this.id || !payment.externalId) throw new Error("Платёж не создан через NOWPayments");
    const secret = secrets.NOWPAYMENTS_IPN_SECRET;
    if (!secret) throw new Error("NOWPayments IPN secret is not configured");
    const price = Number(fromMinor(payment.amountMinor));
    const payload = {
      payment_id: Date.now(),
      parent_payment_id: null,
      invoice_id: /^\d+$/.test(payment.externalId) ? Number(payment.externalId) : payment.externalId,
      payment_status: status,
      pay_address: "sandbox-test",
      price_amount: price,
      price_currency: payment.currency.toLowerCase(),
      pay_amount: price,
      actually_paid: status === "partially_paid" ? price / 2 : status === "finished" ? price : 0,
      pay_currency: "usdttrc20",
      order_id: payment.id,
      order_description: "Digital services",
      outcome_amount: price,
      outcome_currency: "usdttrc20",
    };
    return { body: JSON.stringify(payload), signature: signIpn(payload, secret) };
  }

  /** Проверяет API-ключ (список монет требует x-api-key), а если заданы — и логин для сверки. */
  async testConnection(): Promise<void> {
    await this.request("GET", "/merchant/coins");
    await this.authenticate();
  }

  /** JWT живёт 5 минут, поэтому берётся заново на каждую сверку. Null — сверка не настроена. */
  private async authenticate(): Promise<string | null> {
    const { secrets } = await this.configs.load(this.id);
    if (!secrets.NOWPAYMENTS_EMAIL || !secrets.NOWPAYMENTS_PASSWORD) return null;
    const { token } = await this.request<{ token?: string }>("POST", "/auth", {
      email: secrets.NOWPAYMENTS_EMAIL,
      password: secrets.NOWPAYMENTS_PASSWORD,
    });
    if (!token) throw new Error("NOWPayments /auth returned no token");
    return token;
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown, jwt?: string): Promise<T> {
    const { mode, secrets } = await this.configs.load(this.id);
    const apiKey = secrets.NOWPAYMENTS_API_KEY;
    if (!apiKey) throw new Error("NOWPayments API key is not configured");
    const res = await fetch(`${API_BASE[mode]}${path}`, {
      method,
      headers: {
        "x-api-key": apiKey,
        Accept: "application/json",
        ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const error = (await res.json().catch(() => null)) as { message?: string } | null;
      // Путь без query: в нём нет секретов, но и лишнего в логах не нужно.
      throw new Error(`NOWPayments ${method} ${path.split("?")[0]}: HTTP ${res.status} ${error?.message ?? ""}`.trim());
    }
    return (await res.json()) as T;
  }
}
