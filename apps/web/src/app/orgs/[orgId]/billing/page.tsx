import { COMMERCIAL_PLANS, foundingStatus, formatMonthlyPrice, getSubscription, listAgents, planSummary, pricingCards, usageCapSummary, usageSummary, type Metric } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton, ActionForm } from "../../../actions";
import { Badge, Card, Empty, inputCls, microsToCents, Money, PageTitle, When } from "../../../ui";

export const metadata = { title: "Plan & billing" };
export const dynamic = "force-dynamic";


const QUOTA_ROWS: { metric: Metric; label: string }[] = [
  { metric: "tasks", label: "Tasks" },
  { metric: "scout.opportunities", label: "New Lead Finder opportunities" },
  { metric: "scout.prospect_rows", label: "Imported prospect rows" },
];

/** One allowance line. limit null = no limit on this plan. */
function Allowance({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd>
        <span className="tnum text-ink">{used.toLocaleString("en-US")} {limit === null ? "· no limit" : `of ${limit.toLocaleString("en-US")}`}</span>
        {limit !== null && (
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded bg-line" role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className={`h-full ${pct >= 90 ? "bg-danger" : "bg-accent"}`} style={{ width: `${pct}%` }} />
          </div>
        )}
      </dd>
    </div>
  );
}

/** Per-plan checkout for owners. Online-purchasable plans only; otherwise the honest fallback. */
function PlanPicker({ orgId }: { orgId: string }) {
  const cards = pricingCards().filter((c) => c.purchasable);
  if (cards.length === 0) {
    // Legacy single-price configuration still works; nothing at all configured says so.
    if (process.env.STRIPE_PRICE_ID && process.env.STRIPE_SECRET_KEY) {
      return (
        <div className="mt-3 flex flex-col gap-2">
          <ActionButton path="billing.checkout" input={{ orgId }} label="Subscribe with Stripe" variant="primary" />
          <p className="text-xs text-muted">Plans and prices are published on the <a className="underline" href="/pricing">pricing page</a>.</p>
        </div>
      );
    }
    return <p className="mt-3 text-sm text-muted">Online checkout isn&apos;t configured on this server yet. Contact the team that runs this site to start a plan.</p>;
  }
  return (
    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
      {cards.map((c) => (
        <div key={c.plan.id} className="flex flex-col gap-2 rounded-md border border-line p-4">
          <div className="flex items-baseline justify-between">
            <span className="font-medium">{c.plan.label}</span>
            {c.display && <span className="text-sm">{c.display.price}<span className="text-muted">{c.display.period}</span></span>}
          </div>
          {c.plan.trialDays > 0 && <span className="text-xs text-accent">{c.plan.trialDays}-day trial, then the price shown unless you cancel</span>}
          <ActionButton path="billing.checkout" input={{ orgId, plan: c.plan.id }} label={`Choose ${c.plan.label}`} variant="primary" />
        </div>
      ))}
    </div>
  );
}

export default async function BillingPage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<{ checkout?: string }> }) {
  const { orgId } = await params;
  const q = await searchParams;
  const { userId, isOwner } = await orgContext(orgId);
  const [usage, plan, sub, agents, caps, founding] = await Promise.all([
    usageSummary({ actorUserId: userId, orgId }),
    planSummary({ actorUserId: userId, orgId }),
    getSubscription({ actorUserId: userId, orgId }),
    listAgents({ actorUserId: userId, orgId }),
    usageCapSummary({ actorUserId: userId, orgId }),
    foundingStatus({ actorUserId: userId, orgId }),
  ]);
  const pct = usage.budgetMicros ? Math.min(100, Math.round((usage.spentMicros / usage.budgetMicros) * 100)) : 100;
  const name = (id: string | null) => agents.find((a) => a.id === id)?.displayName ?? "Routing";
  return (
    <div className="flex flex-col gap-6">
      <PageTitle sub={`Usage for ${usage.period}. AI work stops for the month when the budget is reached, before any further model call.`}>Billing</PageTitle>
      {q.checkout === "success" && <p role="status" className="text-sm text-accent">Thanks. Your subscription will show here once Stripe confirms it.</p>}
      <Card title="AI spend this month">
        <div className="mb-2 flex items-baseline justify-between text-sm">
          <span className="text-2xl font-semibold"><Money cents={microsToCents(usage.spentMicros)} /></span>
          <span className="text-muted">of <Money cents={microsToCents(usage.budgetMicros)} /> budget</span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded bg-line" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Budget used">
          <div className={`h-full ${pct >= 90 ? "bg-danger" : "bg-accent"}`} style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-2 text-xs text-muted">Costs use the per-token prices configured on this server; check them against your model provider's current price list.</p>
        {usage.byAgent.length > 0 && (
          <ul className="mt-4 divide-y divide-line text-sm">
            {usage.byAgent.map((a) => (
              <li key={a.agentId ?? "none"} className="flex justify-between py-2"><span>{name(a.agentId)}</span><span><Money cents={microsToCents(a.costMicros)} /> · {a.calls} calls</span></li>
            ))}
          </ul>
        )}
        {isOwner && (
          <div className="mt-4 flex flex-col gap-4">
            <ActionForm path="billing.setPostal" fixed={{ orgId }} submitLabel="Save postal address">
              <label className="flex flex-col gap-1 text-sm">Postal address for customer email
                <input name="address" required minLength={8} maxLength={300} placeholder="Street, city, region, postal code" className={inputCls} />
              </label>
              <p className="text-xs text-muted">Commercial email is refused until this is saved. It is printed in the footer with an unsubscribe link.</p>
            </ActionForm>
            <ActionForm path="billing.setBudget" fixed={{ orgId }} submitLabel="Set monthly budget">
              <label className="flex flex-col gap-1 text-sm">Monthly AI budget (US cents)
                <input name="budgetCents" type="number" min={0} max={1000000} required defaultValue={Math.round(usage.budgetMicros / 10_000)} className={`${inputCls} w-48`} />
              </label>
            </ActionForm>
          </div>
        )}
      </Card>
      {caps.enforced && (
        <Card title="Voice, text, and AI actions this month">
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
            <Allowance label="Voice minutes" used={caps.voice.used} limit={caps.voice.limit} />
            <Allowance label="Text segments" used={caps.sms.used} limit={caps.sms.limit} />
            <Allowance label="AI actions" used={caps.ai.used} limit={caps.ai.limit} />
          </dl>
          <p className="mt-3 text-sm text-muted">A warning shows at 80 percent. At 100 percent that action stops until the plan changes. Asking to move up does not charge a card.</p>
          {(caps.voice.warning || caps.sms.warning || caps.ai.warning) && (
            <p role="status" className="mt-2 text-sm text-warn">At least one cap is at 80 percent or more.</p>
          )}
          {isOwner && (
            <div className="mt-3 flex flex-wrap gap-2">
              {COMMERCIAL_PLANS.filter((p) => p.id !== caps.planId).map((p) => (
                <ActionButton key={p.id} path="batch2.requestUpgrade" input={{ orgId, planId: p.id }} label={`Ask for ${p.label} (${formatMonthlyPrice(p.monthlyCents)}/mo)`} />
              ))}
            </div>
          )}
        </Card>
      )}
      {founding.enabled && (
        <Card title="Founding offer">
          <p className="text-sm">First 10 businesses: Growth at $149 a month for 12 months. {founding.remaining} seat{founding.remaining === 1 ? "" : "s"} left. No card is charged here.</p>
          {founding.claimed && <p className="mt-2 text-sm text-accent">This workspace claimed a seat{founding.expiresAt ? ` through ${founding.expiresAt.slice(0, 10)}` : ""}.</p>}
          {isOwner && !founding.claimed && founding.remaining > 0 && (
            <div className="mt-3"><ActionButton path="batch2.claimFounding" input={{ orgId }} label="Claim a founding seat" variant="primary" confirm="Claim Growth at $149 for 12 months? This does not charge a card." /></div>
          )}
        </Card>
      )}
      <Card title={<span className="flex flex-wrap items-center gap-2">Plan: {plan.plan.label} {plan.pastDue && <Badge tone="danger">payment failed</Badge>}</span>}>
        {plan.pastDue && (
          <p role="alert" className="mb-3 rounded-md border border-danger/50 bg-danger/10 px-3 py-2 text-sm">
            Stripe couldn&apos;t take the last payment. Your plan stays active for now; update the card in Stripe to keep it.
          </p>
        )}
        {plan.trialExpired && plan.trialEndsAt && (
          <p role="alert" className="mb-3 rounded-md border border-warn/50 bg-warn/10 px-3 py-2 text-sm">
            Your trial ended <When date={plan.trialEndsAt} />, so this workspace is on the {plan.plan.label} plan. Choose a plan below to restore the higher limits.
          </p>
        )}
        {!plan.trialExpired && plan.trialEndsAt && (
          <p className="mb-3 text-sm text-muted">
            Trial ends <When date={plan.trialEndsAt} />. After that this workspace falls back to the base plan unless a subscription is active.
          </p>
        )}
        <dl className="mb-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <Allowance label="Seats" used={plan.seatsUsed} limit={plan.plan.limits.seats} />
          {QUOTA_ROWS.filter((m) => plan.plan.limits[m.metric] !== 0).map((m) => (
            <Allowance key={m.metric} label={`${m.label} this month`} used={plan.usage[m.metric]} limit={plan.plan.limits[m.metric]} />
          ))}
        </dl>
        {!plan.plan.features.includes("scout") && (
          <p className="mb-3 text-sm text-muted">Lead Finder is part of the Pro and Enterprise plans.</p>
        )}
        {sub ? (
          <>
            <p className="text-sm">Subscription <Badge tone={sub.status === "active" || sub.status === "trialing" ? "accent" : "warn"}>{sub.status}</Badge> renews <When date={sub.currentPeriodEnd} /></p>
            <p className="mt-2 text-sm leading-relaxed">It renews until you cancel. Cancel, update the card, and download invoices in Stripe.</p>
            {isOwner && <div className="mt-3"><ActionButton path="billing.portal" input={{ orgId }} label="Manage subscription in Stripe" variant="primary" /></div>}
            <p className="mt-2 text-xs text-muted">A second checkout is refused while this subscription is active, trialing, or past due.</p>
          </>
        ) : (
          <>
            <Empty>No subscription yet.</Empty>
            {isOwner && <PlanPicker orgId={orgId} />}
          </>
        )}
      </Card>
    </div>
  );
}
