"use client";

/**
 * Онлайн-функция «Withdraw from contract» (Directive (EU) 2023/2673; Internal Review,
 * Part V, п. 9). Работает и без входа (закрытый или заблокированный аккаунт): тогда
 * договор указывается вручную, а от автоматических заявок защищает Turnstile.
 * После «Confirm withdrawal» показывается квитанция с текстом заявления, датой и
 * временем получения; та же квитанция уходит на указанный email.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "../../../context/auth";
import { ApiError, legal, payments, type PaymentSummary, type WithdrawalReceipt } from "../../../lib/api";
import TurnstileWidget from "../../components/TurnstileWidget";

function orderLabel(p: PaymentSummary): string {
  const amount = new Intl.NumberFormat("en", { style: "currency", currency: p.currency }).format(p.amountMinor / 100);
  const date = new Date(p.paidAt ?? p.createdAt).toLocaleDateString("en-GB");
  return `${p.productTitle} — ${amount} — ${date} — order ${p.id.slice(0, 8).toUpperCase()}`;
}

export default function WithdrawForm() {
  const { user, loading } = useAuth();
  const [orders, setOrders] = useState<PaymentSummary[]>([]);
  const [paymentId, setPaymentId] = useState("");
  const [contractRef, setContractRef] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [statement, setStatement] = useState("");
  const [statementTouched, setStatementTouched] = useState(false);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<WithdrawalReceipt | null>(null);

  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json())
      .then((d: { turnstileSiteKey: string | null }) => setTurnstileSiteKey(d.turnstileSiteKey))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!user) return;
    setEmail((v) => v || user.email);
    payments
      .list()
      .then((list) => setOrders(list.filter((p) => ["paid", "partially_refunded"].includes(p.status))))
      .catch(() => {});
  }, [user]);

  const selectedOrder = useMemo(() => orders.find((o) => o.id === paymentId) ?? null, [orders, paymentId]);
  const contractText = selectedOrder ? orderLabel(selectedOrder) : contractRef.trim();

  // Заявление по умолчанию — по модели формы отказа; пользователь может изменить текст.
  useEffect(() => {
    if (statementTouched) return;
    setStatement(
      `I hereby give notice that I withdraw from my contract for the supply of the following digital content or service: ${contractText || "[describe the purchase]"}.`,
    );
  }, [contractText, statementTouched]);

  const onVerify = useCallback((t: string) => setTurnstileToken(t), []);
  const onExpire = useCallback(() => setTurnstileToken(undefined), []);

  const needsCaptcha = !user && !!turnstileSiteKey;
  const canSubmit =
    !busy && name.trim().length >= 2 && /\S+@\S+\.\S+/.test(email) && contractText.length >= 2 &&
    statement.trim().length >= 10 && (!needsCaptcha || !!turnstileToken);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const r = await legal.withdraw({
        name: name.trim(),
        email: email.trim(),
        contractRef: contractText,
        statement: statement.trim(),
        paymentId: selectedOrder?.id,
        turnstileToken,
      });
      setReceipt(r);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 429
          ? "Too many attempts. Please wait a minute and try again, or email support@virtflirt.ai."
          : "We could not submit your withdrawal. Please try again or send your statement to support@virtflirt.ai.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (receipt) {
    const at = new Date(receipt.receivedAt);
    return (
      <div className="legal-receipt" role="status">
        <b>Withdrawal received — reference {receipt.caseRef}</b>
        {"\n\n"}
        We received your withdrawal from {receipt.contractRef} on {at.toUTCString()} ({at.toLocaleString()} your
        time).{"\n\n"}
        Your statement: {receipt.statement}
        {"\n\n"}
        We will explain any amount due for service supplied at your express request and process any reimbursement
        within the applicable legal deadline. Contact support@virtflirt.ai with reference {receipt.caseRef}.
        {"\n\n"}
        {receipt.emailed
          ? `A copy of this acknowledgement was sent to ${email.trim()}.`
          : "Please save or print this page as your acknowledgement."}
      </div>
    );
  }

  return (
    <form className="legal-form" onSubmit={submit}>
      {!loading && !user && (
        <p className="legal-note">
          You do not need to sign in. If you can, <Link href="/login">sign in</Link> to choose the order from your
          purchase history.
        </p>
      )}

      {orders.length > 0 && (
        <label>
          Order or contract
          <select value={paymentId} onChange={(e) => setPaymentId(e.target.value)}>
            <option value="">Other — describe below</option>
            {orders.map((o) => (
              <option key={o.id} value={o.id}>
                {orderLabel(o)}
              </option>
            ))}
          </select>
        </label>
      )}
      {!selectedOrder && (
        <label>
          Order or contract identifier
          <input
            type="text"
            value={contractRef}
            onChange={(e) => setContractRef(e.target.value)}
            placeholder="e.g. order number from your receipt, plan name and purchase date"
            maxLength={300}
            required
          />
        </label>
      )}
      <label>
        Your name
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required />
      </label>
      <label>
        Email for the acknowledgement
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} required />
      </label>
      <label>
        Your statement
        <textarea
          value={statement}
          onChange={(e) => {
            setStatementTouched(true);
            setStatement(e.target.value);
          }}
          maxLength={4000}
          required
        />
      </label>
      <p className="legal-note">
        Do not include a full card number, card security code, wallet private key or recovery phrase.
      </p>
      {needsCaptcha && turnstileSiteKey && (
        <TurnstileWidget siteKey={turnstileSiteKey} onVerify={onVerify} onExpire={onExpire} />
      )}
      {error && <div className="legal-error">{error}</div>}
      <div className="legal-actions">
        <button type="submit" className="legal-btn" disabled={!canSubmit}>
          {busy ? "Submitting…" : "Confirm withdrawal"}
        </button>
      </div>
    </form>
  );
}
