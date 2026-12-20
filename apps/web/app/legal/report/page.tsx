import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import ReportForm from "./ReportForm";

export const metadata: Metadata = {
  title: "Report content or request removal | VirtFlirt",
  description:
    "Report illegal content, non-consensual intimate imagery or real-person likeness concerns on VirtFlirt. No account needed.",
  robots: { index: true, follow: true },
};

export default function ReportPage() {
  return (
    <article className="legal-doc">
      <h1>Report content or request removal</h1>
      <p>
        You can report content on VirtFlirt without an account. You can also email abuse@virtflirt.ai. See the{" "}
        <Link href="/legal/content-removal">Content Reporting and Removal Policy</Link> for how we review reports. For an
        immediate danger to a person, contact local emergency services; this form is not an emergency service.
      </p>
      <Suspense fallback={null}>
        <ReportForm />
      </Suspense>
    </article>
  );
}
