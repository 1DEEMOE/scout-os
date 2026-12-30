import { getBudget, getDiscoveryStorage, getPeriodReport, getRevenueReport, isPeriodKey, planSummary, type RevenueReport } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Badge, Card, Empty, MoneyUsd, PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { StorageOff } from "../storage-off";
import { humanCategory } from "../autopilot/status";
import { AttributionBar } from "./attribution-bar";
import { PeriodSection } from "./period-section";
import { PolicyForm } from "./policy-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Results" };
const pct = (r: RevenueReport["groups"]["byCategory"][number]["responded"]) => (r.rate === null ? "Not enough data" : `${Math.round(r.rate * 100)}% (${r.n} of ${r.of})`);
const Row = ({ label, children, strong }: { label: string; children: React.ReactNode; strong?: boolean }) => (
  <div className={`flex min-w-0 items-baseline justify-between gap-4 ${strong ? "border-t border-line pt-1 font-semibold" : ""}`}><dt className="min-w-0 [overflow-wrap:anywhere]">{label}</dt><dd className="min-w-0 text-right [overflow-wrap:anywhere]">{children}</dd></div>
);

export default async function ResultsPage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<{ period?: string }> }) {
  const { orgId } = await params;
  const sp = await searchParams; const period = isPeriodKey(sp.period) ? sp.period : "all";
  const { userId, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="What you have recorded, what it cost, and what it does and does not show. Nothing here is predicted.">Results</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;
  if (!(await getDiscoveryStorage({ actorUserId: userId, orgId })).ready) return <div>{title}<ScoutTabs orgId={orgId} active="results" role={org.role} /><StorageOff what="Results" /></div>;
  const r = await getRevenueReport({ actorUserId: userId, orgId });
  const b = await getBudget({ actorUserId: userId, orgId });
  const pr = await getPeriodReport({ actorUserId: userId, orgId, period });
  const canPolicy = org.role === "owner" || org.role === "admin";
  const f = r.funnel; const empty = f.discovered === 0;
  const steps: [string, number][] = [["Businesses found", f.discovered], ["Researched", f.researched], ["Contacted with permission", f.contacted], ["Replied", f.responded], ["Quotes requested", f.quoted], ["Appointments booked", f.appointments], ["Customers", f.customers], ["Customers who paid", f.withRevenue]];
  const measured = r.cost.parts.filter((p) => p.basis === "measured").length;
  const att = r.attribution;
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="results" role={org.role} />
      {empty && <Empty><strong className="block text-ink">Nothing to report yet</strong>Results are built from businesses in Opportunities and what you record about them. Once a scan has results, use “Record what happened” on a business to start. Until then there are no numbers, and none are estimated.</Empty>}

      <section aria-labelledby="summary" className="mb-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 sm:p-6">
        <h2 id="summary" className="text-xl font-semibold">At a glance, all time</h2>
        <dl className="mt-3 grid gap-x-8 gap-y-4 sm:grid-cols-3">
          <div className="sm:col-span-1"><dt className="text-sm text-muted">Net collected, as recorded</dt><dd className="text-3xl font-semibold"><MoneyUsd usd={r.revenue.netCollectedUsd} /></dd><dd className="text-sm text-muted">Money you recorded as received, minus refunds. Entered by you, not read from a bank.</dd></div>
          <div><dt className="text-sm text-muted">Customers recorded</dt><dd className="text-3xl font-semibold tnum">{f.customers}</dd><dd className="text-sm text-muted">Businesses you marked as customers.</dd></div>
          <div><dt className="text-sm text-muted">Businesses found</dt><dd className="text-3xl font-semibold tnum">{f.discovered}</dd><dd className="text-sm text-muted">In Opportunities. Finding one is not a sign it will buy.</dd></div>
        </dl>
        <p className="mt-4 text-sm text-muted">This is every outcome recorded so far, with no date range applied. Totals are not forecasts and are not profit.</p>
      </section>

      <PeriodSection orgId={orgId} report={pr} />

      <section aria-labelledby="funnel" className="mb-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 sm:p-6">
        <h2 id="funnel" className="text-xl font-semibold">From finding a business to getting paid</h2>
        <ol className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{steps.map(([l, n]) => <li key={l} className="rounded-md border border-line p-3"><p className="text-2xl font-semibold tnum">{n}</p><p className="text-sm text-muted">{l}{f.discovered > 0 && l !== "Businesses found" ? <span className="tnum"> · of {f.discovered} found</span> : null}</p></li>)}</ol>
        <p className="mt-3 text-sm text-muted">Counts, not conversion rates. A business can have an outcome recorded without every earlier step being recorded, so these are not a strict funnel. {r.basis}</p>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Money recorded, all time">
          <dl className="grid gap-1 text-base">
            <Row label="Booked (promised)"><MoneyUsd usd={r.revenue.bookedUsd} /></Row>
            <Row label="Invoiced"><MoneyUsd usd={r.revenue.invoicedUsd} /></Row>
            <Row label="Collected"><MoneyUsd usd={r.revenue.collectedUsd} /></Row>
            <Row label="Refunded"><MoneyUsd usd={r.revenue.refundedUsd} /></Row>
            <Row label="Net collected" strong><MoneyUsd usd={r.revenue.netCollectedUsd} /></Row>
          </dl>
          <p className="mt-2 text-sm text-muted"><MoneyUsd usd={r.revenue.manuallyReportedCollectedUsd} /> was entered by hand and <MoneyUsd usd={r.revenue.confirmedCollectedUsd} /> was confirmed against a payment record. {r.revenue.note}</p>
          <details className="mt-1"><summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-accent underline decoration-accent/40 underline-offset-4">What these words mean</summary>
            <dl className="grid gap-1 pb-2 text-sm text-muted">
              <div><dt className="inline font-medium text-ink">Booked: </dt><dd className="inline">a price or deal you recorded. Not money received.</dd></div>
              <div><dt className="inline font-medium text-ink">Invoiced: </dt><dd className="inline">an amount you recorded as billed. Not money received.</dd></div>
              <div><dt className="inline font-medium text-ink">Collected: </dt><dd className="inline">money you recorded as received. Mistakes you marked are left out.</dd></div>
              <div><dt className="inline font-medium text-ink">Net collected: </dt><dd className="inline">collected minus refunds. Never more than was collected.</dd></div>
            </dl>
          </details>
        </Card>
        <Card title="How much of it Nodwright can be tied to">
          <dl className="grid gap-1 text-base">
            <Row label="Assisted: interaction before the sale"><span className="tnum">{att.assistedCustomers}</span> · <MoneyUsd usd={att.assistedNetUsd} /></Row>
            <Row label="Customer said how they found you"><span className="tnum">{att.customerReportedCustomers}</span> · <MoneyUsd usd={att.customerReportedNetUsd} /></Row>
            <Row label="No Nodwright link recorded"><span className="tnum">{att.unattributedCustomers}</span> · <MoneyUsd usd={att.unattributedNetUsd} /></Row>
            <Row label="Already your customers"><span className="tnum">{att.existingCustomers}</span></Row>
          </dl>
          <AttributionBar parts={[{ label: "Assisted", usd: att.assistedNetUsd, cls: "bg-accent" }, { label: "Customer said how they found you", usd: att.customerReportedNetUsd, cls: "bg-accent/50" }, { label: "Not tied to Nodwright", usd: att.unattributedNetUsd, cls: "bg-line" }]} />
          <p role="note" className="mt-2 text-sm">{att.disclosure}</p>
          <p className="mt-2 text-sm text-muted">{r.policy.note} Window: {r.policy.windowDays} days (version {r.policy.version}). A sale counts as assisted when a recorded interaction came before it inside that window. That shows the two are associated, not that one caused the other.</p>
          {canPolicy && <details className="mt-2"><summary className="inline-flex min-h-11 cursor-pointer items-center text-base font-medium text-accent">Change the window</summary><div className="mt-2"><PolicyForm orgId={orgId} windowDays={r.policy.windowDays} /></div></details>}
        </Card>
        <Card title="What it cost">
          <p className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"><Badge tone={r.cost.complete ? "accent" : "warn"}>{r.cost.complete ? "All costs measured" : "Partial cost coverage"}</Badge> <span className="tnum text-muted">{measured} of {r.cost.parts.length}</span><span className="text-muted"> cost categories measured.</span></p>
          <ul className="grid gap-1 text-base">{r.cost.parts.map((p) => <li key={p.key} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"><span className="min-w-0 [overflow-wrap:anywhere]">{p.label}</span><span className="min-w-0 text-right">{p.usd === null ? <Badge>Not measured</Badge> : <><MoneyUsd usd={p.usd} />{p.basis === "partial" && <> <Badge tone="warn">Partly measured</Badge></>}</>}</span></li>)}</ul>
          <p className="mt-2 text-sm text-muted">{r.cost.note}</p>
          <dl className="mt-3 grid gap-2 text-base">
            <div><dt className="text-muted">Cost per customer</dt><dd>{r.costPerAcquiredCustomer.usd === null ? "Not shown" : <><MoneyUsd usd={r.costPerAcquiredCustomer.usd} /> (limited estimate)</>}</dd><dd className="text-sm text-muted">{r.costPerAcquiredCustomer.note}</dd></div>
            <div><dt className="text-muted">Return on investment</dt><dd>{r.roi.limitedEstimate === null ? "Not shown" : `${Math.round(r.roi.limitedEstimate * 100)}% (limited estimate)`}</dd><dd className="text-sm text-muted">{r.roi.note}</dd></div>
            <div><dt className="text-muted">Profit</dt><dd>Not shown</dd><dd className="text-sm text-muted">{r.contributionProfit.note}</dd></div>
          </dl>
          <p className="mt-2 text-sm text-muted">A defensible return needs every cost recorded (including your subscription and your own time), money confirmed against payment records, and enough customers to mean something. Until then these figures are shown separately and never combined into a profit.</p>
        </Card>
        <Card title="Research spending this month">
          <dl className="grid gap-1 text-base">
            <Row label="Spent"><MoneyUsd usd={b.month.actualUsd} /></Row>
            <Row label="Held for queued work"><MoneyUsd usd={b.month.reservedUsd} /></Row>
            <Row label="Left this month"><MoneyUsd usd={b.month.remainingUsd} /> of <MoneyUsd usd={b.effectiveMonthlyUsd} /></Row>
            <Row label="Left today"><MoneyUsd usd={b.day.remainingUsd} /> of <MoneyUsd usd={b.limits.dailyUsd} /></Row>
          </dl>
          <p className="mt-2 text-sm text-muted">{b.note} This is your allowance for research, not an invoice. Test sends in Autopilot cost nothing and are not counted.</p>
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
              <thead><tr className="text-sm text-muted"><th scope="col" className="py-1 pr-3">Group</th><th scope="col" className="pr-3 text-right">Found</th><th scope="col" className="pr-3 text-right">Researched</th><th scope="col">Replied</th></tr></thead>
              <tbody>{rows.map((g) => <tr key={g.label} className="border-t border-line"><th scope="row" className="py-1 pr-3 font-normal">{label === "By business type" ? humanCategory(g.label) : g.label}</th><td className="pr-3 text-right tnum">{g.discovered}</td><td className="pr-3 text-right tnum">{g.researched}</td><td className="tnum">{pct(g.responded)}</td></tr>)}</tbody>
            </table>
          </div>
        ))}
        <p className="mt-3 text-sm text-muted">These are patterns in what you recorded. They do not change any Autopilot setting; you decide.</p>
      </section>
    </div>
  );
}
