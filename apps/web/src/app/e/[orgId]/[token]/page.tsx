import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppError, getPublicEstimateByLink } from "@wos/core";
import { money } from "../../../ui";
import { DecideForm } from "./decide-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your estimate", robots: { index: false, follow: false } };

/**
 * Public estimate page — the link a customer gets by text. No sign-in; the
 * 64-hex token in the URL is the capability. Accepting or declining here is
 * the customer's own action (tier 3, audited as actor "public_link"); nothing
 * is ever auto-charged and no payment link is shown until the estimate has
 * been accepted.
 */
export default async function EstimatePage({ params }: { params: Promise<{ orgId: string; token: string }> }) {
  const { orgId, token } = await params;
  const est = await getPublicEstimateByLink(orgId, token).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });

  const open = est.status === "sent" || est.status === "viewed";
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-6">
      <div>
        <h1 className="text-display font-semibold break-words">Estimate {est.number}</h1>
        <p className="mt-1 text-sm text-muted">Prepared for {est.customerName}.</p>
      </div>

      <div className="rounded-lg border border-line">
        <ul className="divide-y divide-line text-sm">
          {est.items.map((it, i) => (
            <li key={i} className="flex items-center justify-between gap-4 px-4 py-2">
              <span>
                {it.label}
                {it.qty !== 1 && <span className="text-muted"> × {it.qty}</span>}
              </span>
              <span>{money(it.unitCents * it.qty, est.currency)}</span>
            </li>
          ))}
        </ul>
        <div className="flex flex-col gap-1 border-t border-line px-4 py-3 text-sm">
          <div className="flex justify-between text-muted">
            <span>Subtotal</span>
            <span>{money(est.subtotalCents, est.currency)}</span>
          </div>
          {est.taxCents > 0 && (
            <div className="flex justify-between text-muted">
              <span>Tax ({(est.taxRateBps / 100).toFixed(2)}%)</span>
              <span>{money(est.taxCents, est.currency)}</span>
            </div>
          )}
          <div className="flex justify-between font-semibold">
            <span>Total</span>
            <span>{money(est.totalCents, est.currency)}</span>
          </div>
        </div>
      </div>

      {est.note && <p className="text-sm text-muted">{est.note}</p>}

      {open && <DecideForm orgId={orgId} token={token} />}
      {est.status === "accepted" && (
        <div className="rounded-lg border border-line p-4 text-sm">
          <p className="font-semibold">Accepted — thank you{est.signerName ? `, ${est.signerName}` : ""}.</p>
          <p className="mt-1 text-muted">{est.payment?.url ? "A secure payment link is on its way." : "The team will follow up to schedule the work and take payment. Nothing has been charged."}</p>
        </div>
      )}
      {est.status === "paid" && (
        <div className="rounded-lg border border-line p-4 text-sm">
          <p className="font-semibold">Paid in full — thank you.</p>
        </div>
      )}
      {est.status === "declined" && <p className="rounded-lg border border-line p-4 text-sm">This estimate was declined. If that was a mistake, just reply to the message you received.</p>}
      {est.status === "cancelled" && <p className="rounded-lg border border-line p-4 text-sm">This estimate is no longer available. Please contact the business for an updated one.</p>}
      {est.status === "draft" && <p className="rounded-lg border border-line p-4 text-sm">This estimate hasn't been finalized yet. Please check back shortly.</p>}
    </div>
  );
}
