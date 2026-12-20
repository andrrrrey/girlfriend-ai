import type { Metadata } from "next";
import Link from "next/link";
import WithdrawForm from "./WithdrawForm";

export const metadata: Metadata = {
  title: "Withdraw from contract | VirtFlirt",
  description:
    "Online withdrawal function for VirtFlirt purchases where a statutory withdrawal right applies. Separate from cancelling a renewal.",
  robots: { index: true, follow: true },
};

export default function WithdrawPage() {
  return (
    <article className="legal-doc">
      <h1>Withdraw from contract</h1>
      <p>
        Use this function to withdraw from a contract for which a statutory withdrawal right applies. Withdrawal is
        different from cancelling a future renewal: to stop your subscription from renewing, use{" "}
        <Link href="/subscription">Cancel renewal</Link> in your account billing settings.
      </p>
      <p>
        You may also use the <Link href="/legal/withdrawal-form">Model Withdrawal Form</Link> or send another clear
        statement to support@virtflirt.ai or by post to V.L. CINTARA LIMITED, Grigoriou Vernardaki, 8, Agios
        Athanasios, 4102, Limassol, Cyprus. See the{" "}
        <Link href="/legal/billing-refunds">Billing, Subscriptions, Cancellation and Refund Policy</Link> for how
        withdrawal and refunds work.
      </p>
      <WithdrawForm />
    </article>
  );
}
