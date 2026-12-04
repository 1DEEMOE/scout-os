import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { checkoutRenewalDisclosure, listMyOrgs, planCatalog, planSpec } from "@wos/core";
import { getSessionUserId } from "@/server/auth";
import { startCheckout } from "./actions";

export const dynamic = "force-dynamic";

const card = "mx-auto flex max-w-md flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-7";

/**
 * Confirms a plan, then POSTs to start Stripe Checkout.
 * GET does not create a session, so a refresh cannot open a second one.
 */
export default async function PricingStartPage({ searchParams }: { searchParams: Promise<{ plan?: string; org?: string; error?: string }> }) {
  const { plan, org, error } = await searchParams;
  const known = plan ? planCatalog().some((p) => p.id === plan) : false;
  if (!plan || !known) redirect("/pricing");

  const userId = await getSessionUserId(await headers());
  if (!userId) redirect(`/sign-up?next=${encodeURIComponent(`/pricing/start?plan=${plan}`)}`);

  const orgs = await listMyOrgs({ actorUserId: userId });
  if (orgs.length === 0) redirect(`/orgs?next=${encodeURIComponent(`/pricing/start?plan=${plan}`)}`);

  const chosen = org ? orgs.find((o) => o.orgId === org) : orgs.length === 1 ? orgs[0] : undefined;
  if (!chosen) {
    return (
      <div className={card}>
        <h1 className="text-display font-semibold">Which workspace is this plan for?</h1>
        <ul className="flex flex-col gap-2">
          {orgs.map((o) => (
            <li key={o.orgId}>
              <a className="flex min-h-11 items-center justify-between rounded-lg border border-line px-4 hover:bg-line/40" href={`/pricing/start?plan=${plan}&org=${o.orgId}`}>
                <span className="font-medium">{o.name}</span>
                <span className="text-xs uppercase tracking-wide text-muted">{o.role}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const spec = planSpec(plan);
  const disclosure = checkoutRenewalDisclosure(spec.trialDays);
  return (
    <div className={card}>
      <h1 className="text-display font-semibold">Continue to checkout</h1>
      <p className="text-sm leading-relaxed">
        {spec.label}
        {spec.trialDays > 0 ? ` includes a ${spec.trialDays}-day trial. When the trial ends, the subscription renews at the price Stripe shows unless you cancel first.` : " renews at the price and cadence Stripe shows until you cancel."}
      </p>
      <p className="text-sm leading-relaxed text-muted">{disclosure}</p>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <form action={startCheckout}>
        <input type="hidden" name="plan" value={plan} />
        <input type="hidden" name="orgId" value={chosen.orgId} />
        <button type="submit" className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-accent px-4 font-medium text-white">
          Continue to Stripe
        </button>
      </form>
      <a className="inline-flex min-h-11 items-center text-sm font-medium text-accent underline underline-offset-4" href="/pricing">Back to plans</a>
    </div>
  );
}
