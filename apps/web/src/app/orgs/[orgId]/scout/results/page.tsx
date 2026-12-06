import { getBudget, getRevenueReport, planSummary, type RevenueReport } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Badge, Card, Empty, PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { PolicyForm } from "./policy-form";

export const dynamic = "force-dynamic";
const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: n < 10 ? 2 : 0 });
const pct = (r: RevenueReport["groups"]["byCategory"][number]["responded"]) => (r.rate === null ? "Not enough data" : `${Math.round(r.rate * 100)}% (${r.n} of ${r.of})`);

export default async function ResultsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="What you have recorded, what it cost, and what it does and does not show. Nothing here is predicted.">Results</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;
  const r = await getRevenueReport({ actorUserId: userId, orgId });
  const b = await getBudget({ actorUserId: userId, orgId });
  const canPolicy = org.role === "owner" || org.role === "admin";
  const f = r.funnel; const empty = f.discovered === 0;
  const steps: [string, number][] = [["Businesses found", f.discovered], ["Researched", f.researched], ["Contacted with permission", f.contacted], ["Replied", f.responded], ["Quotes requested", f.quoted], ["Appointments booked", f.appointments], ["Customers", f.customers], ["Customers who paid", f.withRevenue]];
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="results" role={org.role} />
      {empty && <Empty><strong className="block text-ink">Nothing to report yet</strong>Results are built from businesses on your Radar and what you record about them. Once a scan has results, use “Record what happened” on a business to start. Until then there are no numbers, and none are estimated.</Empty>}
      <section aria-labelledby="funnel" className="mb-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 sm:p-6">
        <h2 id="funnel" className="text-xl font-semibold">From finding a business to getting paid</h2>
        <ol className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{steps.map(([l, n]) => <li key={l} className="rounded-md border border-line p-3"><p className="text-2xl font-semibold">{n}</p><p className="text-sm text-muted">{l}</p></li>)}</ol>
        <p className="mt-3 text-sm text-muted">{r.basis}</p>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Money recorded">
          <dl className="grid gap-1 text-base">
            <div className="flex justify-between"><dt>Booked (promised)</dt><dd>{usd(r.revenue.bookedUsd)}</dd></div>
            <div className="flex justify-between"><dt>Invoiced</dt><dd>{usd(r.revenue.invoicedUsd)}</dd></div>
            <div className="flex justify-between"><dt>Collected</dt><dd>{usd(r.revenue.collectedUsd)}</dd></div>
            <div className="flex justify-between"><dt>Refunded</dt><dd>{usd(r.revenue.refundedUsd)}</dd></div>
            <div className="flex justify-between border-t border-line pt-1 font-semibold"><dt>Net collected</dt><dd>{usd(r.revenue.netCollectedUsd)}</dd></div>
          </dl>
          <p className="mt-2 text-sm text-muted">{usd(r.revenue.manuallyReportedCollectedUsd)} was entered by hand and {usd(r.revenue.confirmedCollectedUsd)} was confirmed against a payment record. {r.revenue.note}</p>
        </Card>
        <Card title="How much of it Nodwright can be tied to">
          <dl className="grid gap-1 text-base">
            <div className="flex justify-between"><dt>Assisted: interaction before the sale</dt><dd>{r.attribution.assistedCustomers} · {usd(r.attribution.assistedNetUsd)}</dd></div>
            <div className="flex justify-between"><dt>Customer said how they found you</dt><dd>{r.attribution.customerReportedCustomers} · {usd(r.attribution.customerReportedNetUsd)}</dd></div>
            <div className="flex justify-between"><dt>Not tied to Nodwright</dt><dd>{r.attribution.unattributedCustomers} · {usd(r.attribution.unattributedNetUsd)}</dd></div>
            <div className="flex justify-between"><dt>Already your customers</dt><dd>{r.attribution.existingCustomers}</dd></div>
          </dl>
          <p role="note" className="mt-2 text-sm">{r.attribution.disclosure}</p>
          <p className="mt-2 text-sm text-muted">{r.policy.note} Window: {r.policy.windowDays} days (version {r.policy.version}).</p>
          {canPolicy && <details className="mt-2"><summary className="inline-flex min-h-11 cursor-pointer items-center text-base font-medium text-accent">Change the window</summary><div className="mt-2"><PolicyForm orgId={orgId} windowDays={r.policy.windowDays} /></div></details>}
        </Card>
        <Card title="What it cost">
          <ul className="grid gap-1 text-base">{r.cost.parts.map((p) => <li key={p.key} className="flex justify-between gap-3"><span>{p.label}</span><span>{p.usd === null ? <Badge>Not measured</Badge> : <>{usd(p.usd)}{p.basis === "partial" && <Badge tone="warn">Partly measured</Badge>}</>}</span></li>)}</ul>
          <p className="mt-2 text-sm text-muted">{r.cost.note}</p>
          <dl className="mt-3 grid gap-2 text-base">
            <div><dt className="text-muted">Cost per customer</dt><dd>{r.costPerAcquiredCustomer.usd === null ? "Not shown" : `${usd(r.costPerAcquiredCustomer.usd)} (limited estimate)`}</dd><dd className="text-sm text-muted">{r.costPerAcquiredCustomer.note}</dd></div>
            <div><dt className="text-muted">Return on investment</dt><dd>{r.roi.limitedEstimate === null ? "Not shown" : `${Math.round(r.roi.limitedEstimate * 100)}% (limited estimate)`}</dd><dd className="text-sm text-muted">{r.roi.note}</dd></div>
            <div><dt className="text-muted">Profit</dt><dd>Not shown</dd><dd className="text-sm text-muted">{r.contributionProfit.note}</dd></div>
          </dl>
        </Card>
        <Card title="Research spending this month">
          <dl className="grid gap-1 text-base">
            <div className="flex justify-between"><dt>Spent</dt><dd>{usd(b.month.actualUsd)}</dd></div>
            <div className="flex justify-between"><dt>Held for queued work</dt><dd>{usd(b.month.reservedUsd)}</dd></div>
            <div className="flex justify-between"><dt>Left this month</dt><dd>{usd(b.month.remainingUsd)} of {usd(b.effectiveMonthlyUsd)}</dd></div>
            <div className="flex justify-between"><dt>Left today</dt><dd>{usd(b.day.remainingUsd)} of {usd(b.limits.dailyUsd)}</dd></div>
          </dl>
          <p className="mt-2 text-sm text-muted">{b.note}</p>
        </Card>
      </div>

      <section aria-labelledby="groups" className="mt-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 sm:p-6">
        <h2 id="groups" className="text-xl font-semibold">What is working so far</h2>
        <p className="mt-1 text-base text-muted">{r.learning.note}</p>
        <div className="mt-3" role="group" aria-label="Things worth a look">
          <h3 className="font-medium">Things worth a look</h3>
          {r.observations.length === 0 ? <p className="mt-1 text-base text-muted">Nothing stands out yet. A group is mentioned only when at least 30 businesses and 5 outcomes back it and its rate is at least twice, or at most half, the overall rate.</p> : (
            <ul className="mt-1 grid gap-3">{r.observations.map((o) => <li key={o.id} className="rounded-md border border-line p-3 text-base"><p>{o.statement}</p><p className="mt-1 text-sm text-muted">{o.reviewHint}</p><details className="mt-1 text-sm"><summary className="min-h-11 cursor-pointer">Why this is not proof</summary><ul className="mt-1 grid gap-1 text-muted">{o.caveats.map((c) => <li key={c}>{c}</li>)}</ul></details></li>)}</ul>
          )}
        </div>
        {([["By business type", r.groups.byCategory], ["By where we found them", r.groups.bySource]] as const).map(([label, rows]) => rows.length > 0 && (
          <div key={label} role="region" aria-label={label} tabIndex={0} className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-base"><caption className="mb-1 text-left font-medium">{label}</caption>
              <thead><tr className="text-sm text-muted"><th scope="col" className="py-1 pr-3">Group</th><th scope="col" className="pr-3">Found</th><th scope="col" className="pr-3">Researched</th><th scope="col">Replied</th></tr></thead>
              <tbody>{rows.map((g) => <tr key={g.label} className="border-t border-line"><th scope="row" className="py-1 pr-3 font-normal">{g.label}</th><td className="pr-3">{g.discovered}</td><td className="pr-3">{g.researched}</td><td>{pct(g.responded)}</td></tr>)}</tbody>
            </table>
          </div>
        ))}
      </section>
    </div>
  );
}
