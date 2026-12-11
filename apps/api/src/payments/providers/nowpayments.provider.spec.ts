import { WebhookRejectedError } from "../payment-provider";
import { NowPaymentsProvider, paymentToEvents, signIpn } from "./nowpayments.provider";

const PAYMENT_ID = "11111111-1111-4111-8111-111111111111";
const IPN_SECRET = "ipn-secret";

const json = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

const ipnBody = (extra: Record<string, unknown> = {}) => ({
  payment_id: 5077125051,
  invoice_id: 777,
  payment_status: "finished",
  order_id: PAYMENT_ID,
  price_amount: 10.5,
  price_currency: "usd",
  pay_currency: "btc",
  fee: { currency: "btc", serviceFee: 0.0000001, depositFee: 0 },
  ...extra,
});

const ipn = (body: Record<string, unknown>, signature = signIpn(body, IPN_SECRET)) => ({
  rawBody: Buffer.from(JSON.stringify(body)),
  headers: { "x-nowpayments-sig": signature },
});

describe("NowPaymentsProvider", () => {
  let fetchMock: jest.Mock;
  let payment: any;
  let config: any;
  let provider: NowPaymentsProvider;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    payment = { id: PAYMENT_ID, provider: "nowpayments", amountMinor: 1050, currency: "USD", externalId: "777" };
    config = { mode: "sandbox", secrets: { NOWPAYMENTS_API_KEY: "api-key", NOWPAYMENTS_IPN_SECRET: IPN_SECRET }, settings: {} };
    const prisma: any = {
      payment: { findFirst: jest.fn(async ({ where }: any) => (where.id === payment.id && where.provider === "nowpayments" ? payment : null)) },
    };
    provider = new NowPaymentsProvider(prisma, { load: async () => config } as any);
  });

  it("создаёт инвойс и возвращает invoice_url", async () => {
    fetchMock.mockResolvedValue(json({ id: "777", invoice_url: "https://nowpayments.io/payment/?iid=777" }));
    const result = await provider.createCheckout({
      payment,
      customer: { userId: "u", email: "a@b.c", lang: "en" },
      returnUrl: "https://site.test/return",
      webhookUrl: "https://site.test/webhook",
    });
    expect(result).toEqual({ externalId: "777", redirectUrl: "https://nowpayments.io/payment/?iid=777" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api-sandbox.nowpayments.io/v1/invoice");
    expect(init.headers["x-api-key"]).toBe("api-key");
    expect(JSON.parse(init.body)).toMatchObject({
      price_amount: 10.5,
      price_currency: "usd",
      order_id: PAYMENT_ID,
      ipn_callback_url: "https://site.test/webhook",
    });
  });

  it("подпись не зависит от порядка ключей", () => {
    expect(signIpn({ b: 1, a: { d: 2, c: 3 } }, "s")).toBe(signIpn({ a: { c: 3, d: 2 }, b: 1 }, "s"));
  });

  it("принимает подписанный IPN finished как оплату инвойса", async () => {
    const events = await provider.parseWebhook(ipn(ipnBody()));
    expect(events).toEqual([
      expect.objectContaining({ kind: "paid", paymentId: PAYMENT_ID, amountMinor: 1050, currency: "USD", externalTransactionId: "invoice:777:paid" }),
    ]);
  });

  it("отклоняет IPN с неверной подписью или без неё", async () => {
    await expect(provider.parseWebhook(ipn(ipnBody(), "a".repeat(128)))).rejects.toBeInstanceOf(WebhookRejectedError);
    await expect(provider.parseWebhook({ rawBody: Buffer.from(JSON.stringify(ipnBody())), headers: {} })).rejects.toBeInstanceOf(
      WebhookRejectedError,
    );
  });

  it("отклоняет IPN чужого инвойса", async () => {
    await expect(provider.parseWebhook(ipn(ipnBody({ invoice_id: 999 })))).rejects.toBeInstanceOf(WebhookRejectedError);
  });

  it("недоплата и повторный депозит идут на проверку без денег", () => {
    const partial = paymentToEvents({ payment_id: 1, payment_status: "partially_paid", actually_paid: 0.1, pay_currency: "btc" }, PAYMENT_ID, "777");
    expect(partial).toEqual([expect.objectContaining({ kind: "fraud_alert" })]);
    const repeated = paymentToEvents({ payment_id: 2, parent_payment_id: 1, payment_status: "finished" }, PAYMENT_ID, "777");
    expect(repeated).toEqual([expect.objectContaining({ kind: "fraud_alert" })]);
  });

  it("тестовое IPN из админки проходит проверку подписи и даёт оплату", async () => {
    const { body, signature } = await provider.buildTestIpn(payment, "finished");
    const events = await provider.parseWebhook({ rawBody: Buffer.from(body), headers: { "x-nowpayments-sig": signature } });
    expect(events).toEqual([expect.objectContaining({ kind: "paid", amountMinor: 1050, currency: "USD" })]);
  });

  it("тестовое IPN нельзя собрать в боевом режиме", async () => {
    config.mode = "live";
    await expect(provider.buildTestIpn(payment, "finished")).rejects.toThrow("sandbox");
  });

  it("без email и пароля сверка ничего не запрашивает", async () => {
    await expect(provider.fetchState(payment)).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("сверка получает JWT и платежи инвойса", async () => {
    config.secrets.NOWPAYMENTS_EMAIL = "m@site.test";
    config.secrets.NOWPAYMENTS_PASSWORD = "pw";
    fetchMock
      .mockResolvedValueOnce(json({ token: "jwt" }))
      .mockResolvedValueOnce(json({ data: [{ payment_id: 5, invoice_id: 777, order_id: PAYMENT_ID, payment_status: "expired" }] }));
    const events = await provider.fetchState(payment);
    expect(events).toEqual([expect.objectContaining({ kind: "expired" })]);
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toContain("/payment/?invoiceId=777");
    expect(init.headers.Authorization).toBe("Bearer jwt");
  });
});
