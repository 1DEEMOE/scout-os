import { getBudget, getDiscoveryStorage, getPeriodReport, getRevenueReport, isPeriodKey, planSummary, type RevenueReport } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { BarCompare, FunnelChart, ProgressMeter } from "../../../../charts";
import { Badge, Card, EmptyState, HeroMetric, HowCounted, MoneyUsd, PageTitle } from "../../../../ui";
import { Icon } from "../../icons";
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
  const title = <PageTitle sub="Is Nodwright paying off? Only what you recorded. Nothing here is predicted.">Results</PageTitle>;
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
  const rev = r.revenue;
  // Nothing recorded at all: no business found, no outcome, no money. One empty state replaces a page of zeros.
  const outcomes = f.contacted + f.responded + f.quoted + f.appointments + f.customers + f.withRevenue;
  const noMoney = rev.bookedUsd === 0 && rev.invoicedUsd === 0 && rev.collectedUsd === 0 && rev.refundedUsd === 0 && f.customers === 0;
  const nothingRecorded = empty && outcomes === 0 && noMoney;
  const costUsd = r.cost.parts.reduce((n, p) => n + (p.usd ?? 0), 0);
  const tiedCustomers = att.assistedCustomers + att.customerReportedCustomers;
  const tiedUsd = att.assistedNetUsd + att.customerReportedNetUsd;
  const funnelSummary = f.discovered === 0 ? "No businesses found yet, so every step is zero." : `${f.discovered} found, ${f.contacted} contacted with permission, ${f.responded} replied and ${f.withRevenue} paid, as recorded.`;
  const groupTable = (label: string, rows: RevenueReport["groups"]["byCategory"]) => (
    <div role="region" aria-label={label} tabIndex={0} className="overflow-x-auto">
      <table className="w-full text-left text-base"><caption className="mb-1 text-left font-medium">{label}</caption>
        <thead><tr className="text-sm text-muted"><th scope="col" className="py-1 pr-3">Group</th><th scope="col" className="pr-3 text-right">Found</th><th scope="col" className="pr-3 text-right">Researched</th><th scope="col">Replied</th></tr></thead>
        <tbody>{rows.map((g) => <tr key={g.label} className="border-t border-line"><th scope="row" className="py-1 pr-3 font-normal">{label === "By business type" ? humanCategory(g.label) : g.label}</th><td className="pr-3 text-right tnum">{g.discovered}</td><td className="pr-3 text-right tnum">{g.researched}</td><td className="tnum">{pct(g.responded)}</td></tr>)}</tbody>
      </table>
    </div>
  );
  const report = (
    <>
      <section aria-labelledby="summary" className="surface-primary mb-6 rounded-[var(--radius-card)] border p-5 sm:p-7">
        <h2 id="summary" className="text-xl font-semibold">At a glance, all time</h2>
        <dl className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <HeroMetric className="col-span-2 lg:col-span-1" label="Net collected, as recorded" value={<MoneyUsd usd={rev.netCollectedUsd} />} tone={rev.netCollectedUsd > 0 ? "good" : undefined} context="Received, minus refunds" />
          <HeroMetric label="Customers recorded" value={f.customers} context={`${f.withRevenue} paid`} />
          <HeroMetric label="Replied" value={f.responded} context={`of ${f.contacted} contacted`} />
          <HeroMetric className="col-span-2 lg:col-span-1" label="Businesses found" value={f.discovered} context={`${f.researched} researched`} />
        </dl>
        <p className="mt-4 text-base" data-testid="payoff">
          <span className="font-medium">Tied to Nodwright:</span> <MoneyUsd usd={tiedUsd} /> from <span className="tnum">{tiedCustomers}</span> customer{tiedCustomers === 1 ? "" : "s"}
          <span className="text-muted"> · </span><span className="font-medium">Cost measured so far:</span> <MoneyUsd usd={costUsd} /> <span className="text-muted">({measured} of {r.cost.parts.length} cost types)</span>
        </p>
        {outcomes === 0 && !empty && (
          <p className="mt-3 flex flex-wrap items-center gap-x-2 text-base"><Icon name="sprout" className="h-5 w-5 text-accent" /><span>No outcomes recorded yet. Open a business and choose “Record what happened”.</span> <a className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4" href={`/orgs/${orgId}/scout/radar`}>Open Opportunities</a></p>
        )}
        <HowCounted>
          <p>Every outcome recorded so far, with no date range. Totals are not forecasts and are not profit.</p>
          <p><span className="font-medium text-ink">Net collected: </span>money you recorded as received, minus refunds. Entered by you, not read from a bank.</p>
          <p><span className="font-medium text-ink">Customers recorded: </span>businesses you marked as customers. <span className="font-medium text-ink">Replied: </span>businesses you recorded as having replied. <span className="font-medium text-ink">Businesses found: </span>listed in Opportunities; finding one is not a sign it will buy.</p>
          <p><span className="font-medium text-ink">Tied to Nodwright: </span>assisted sales plus sales where the customer said they found you through Nodwright. Assisted shows the two are associated, not that one caused the other. Cost covers only the cost types measured, so it is not a return on investment.</p>
        </HowCounted>
      </section>

      {/* Wide screens: two independent column stacks, so a tall card never leaves a gap beside a short one. */}
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-6">
        <PeriodSection orgId={orgId} report={pr} />
        <Card title="Money recorded, all time" icon="money">
          {noMoney && <p className="mb-3 text-base">Nothing recorded yet, so each figure is $0.00: a recorded zero, not an estimate.</p>}
          <dl className="grid gap-1 text-base">
            <Row label="Booked (promised)"><MoneyUsd usd={rev.bookedUsd} /></Row>
            <Row label="Invoiced"><MoneyUsd usd={rev.invoicedUsd} /></Row>
            <Row label="Collected"><MoneyUsd usd={rev.collectedUsd} /></Row>
            <Row label="Refunded"><MoneyUsd usd={rev.refundedUsd} /></Row>
            <Row label="Net collected" strong><MoneyUsd usd={rev.netCollectedUsd} /></Row>
          </dl>
          <p className="mt-2 text-sm text-muted">{!noMoney && <><MoneyUsd usd={rev.manuallyReportedCollectedUsd} /> was entered by hand and <MoneyUsd usd={rev.confirmedCollectedUsd} /> was confirmed against a payment record. </>}{rev.note}</p>
          <HowCounted>
            <p><span className="font-medium text-ink">Booked: </span>a price or deal you recorded. Not money received. <span className="font-medium text-ink">Invoiced: </span>an amount you recorded as billed. Not money received.</p>
            <p><span className="font-medium text-ink">Collected: </span>money you recorded as received. Mistakes you marked are left out. <span className="font-medium text-ink">Net collected: </span>collected minus refunds, never more than was collected.</p>
            {noMoney && <p><MoneyUsd usd={rev.manuallyReportedCollectedUsd} /> was entered by hand and <MoneyUsd usd={rev.confirmedCollectedUsd} /> was confirmed against a payment record.</p>}
          </HowCounted>
        </Card>
        <Card title="How much of it Nodwright can be tied to" icon="shield">
          <dl className="grid gap-1 text-base">
            <Row label="Assisted: interaction before the sale"><span className="tnum">{att.assistedCustomers}</span> · <MoneyUsd usd={att.assistedNetUsd} /></Row>
            <Row label="Customer said how they found you"><span className="tnum">{att.customerReportedCustomers}</span> · <MoneyUsd usd={att.customerReportedNetUsd} /></Row>
            <Row label="No Nodwright link recorded"><span className="tnum">{att.unattributedCustomers}</span> · <MoneyUsd usd={att.unattributedNetUsd} /></Row>
            <Row label="Already your customers"><span className="tnum">{att.existingCustomers}</span></Row>
          </dl>
          <AttributionBar parts={[{ label: "Assisted", usd: att.assistedNetUsd, cls: "bg-accent" }, { label: "Customer said how they found you", usd: att.customerReportedNetUsd, cls: "bg-accent/50" }, { label: "Not tied to Nodwright", usd: att.unattributedNetUsd, cls: "bg-line" }]} />
          <p role="note" className="mt-2 text-sm">{att.disclosure}</p>
          <HowCounted>
            <p>{r.policy.note} Window: {r.policy.windowDays} days (version {r.policy.version}). A sale counts as assisted when a recorded interaction came before it inside that window. That shows the two are associated, not that one caused the other.</p>
          </HowCounted>
          {canPolicy && <details className="mt-1"><summary className="inline-flex min-h-11 cursor-pointer items-center text-base font-medium text-accent">Change the window</summary><div className="mt-2"><PolicyForm orgId={orgId} windowDays={r.policy.windowDays} /></div></details>}
        </Card>

        </div>
        <div className="flex min-w-0 flex-col gap-6">
        <section aria-labelledby="funnel" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-raised)] sm:p-6">
          <h2 id="funnel" className="mb-3 text-xl font-semibold">From finding a business to getting paid</h2>
          <FunnelChart title="Steps from finding a business to getting paid" steps={steps.map(([label, value]) => ({ label, value }))} summary={funnelSummary} />
          <HowCounted>
            <p>Counts, not conversion rates. A business can have an outcome recorded without every earlier step being recorded, so these are not a strict funnel. {r.basis}</p>
          </HowCounted>
        </section>
        <Card title="What it cost" icon="clock">
          <div className="grid gap-3">
            <ProgressMeter label="Research this month" value={b.month.actualUsd + b.month.reservedUsd} max={b.effectiveMonthlyUsd} valueText={<><MoneyUsd usd={b.month.actualUsd} /> spent of <MoneyUsd usd={b.effectiveMonthlyUsd} /></>} />
            <ProgressMeter label="Research today" value={b.limits.dailyUsd - b.day.remainingUsd} max={b.limits.dailyUsd} valueText={<><MoneyUsd usd={b.day.remainingUsd} /> left of <MoneyUsd usd={b.limits.dailyUsd} /></>} />
          </div>
          <p className="mt-2 text-sm text-muted"><MoneyUsd usd={b.month.reservedUsd} /> held for queued work. Your allowance for research, not an invoice.</p>
          <p className="mt-4 mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"><Badge tone={r.cost.complete ? "accent" : "warn"}>{r.cost.complete ? "All costs measured" : "Partial cost coverage"}</Badge> <span className="tnum text-muted">{measured} of {r.cost.parts.length}</span><span className="text-muted"> cost types measured.</span></p>
          <ul className="grid gap-1 text-base">{r.cost.parts.filter((p) => p.usd !== null).map((p) => <li key={p.key} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"><span className="min-w-0 [overflow-wrap:anywhere]">{p.label}</span><span className="min-w-0 text-right"><MoneyUsd usd={p.usd} />{p.basis === "partial" && <> <Badge tone="warn">Partly measured</Badge></>}</span></li>)}</ul>
          {r.cost.parts.some((p) => p.usd === null) && <p className="mt-1 text-base"><Badge>Not measured</Badge> <span className="text-muted">{r.cost.parts.filter((p) => p.usd === null).map((p) => p.label).join(", ")}</span></p>}
          <dl className="mt-3 grid grid-cols-3 gap-3 border-t border-line pt-3 text-base">
            <div className="min-w-0"><dt className="text-sm text-muted">Cost per customer</dt><dd>{r.costPerAcquiredCustomer.usd === null ? "Not shown" : <><MoneyUsd usd={r.costPerAcquiredCustomer.usd} /> (limited estimate)</>}</dd></div>
            <div className="min-w-0"><dt className="text-sm text-muted">Return on investment</dt><dd>{r.roi.limitedEstimate === null ? "Not shown" : `${Math.round(r.roi.limitedEstimate * 100)}% (limited estimate)`}</dd></div>
            <div className="min-w-0"><dt className="text-sm text-muted">Profit</dt><dd>Not shown</dd></div>
          </dl>
          <HowCounted>
            <p>{r.cost.note}</p>
            <p><span className="font-medium text-ink">Cost per customer: </span>{r.costPerAcquiredCustomer.note}</p>
            <p><span className="font-medium text-ink">Return on investment: </span>{r.roi.note}</p>
            <p><span className="font-medium text-ink">Profit: </span>{r.contributionProfit.note}</p>
            <p>A defensible return needs every cost recorded (including your subscription and your own time), money confirmed against payment records, and enough customers to mean something. Until then these figures are shown separately and never combined into a profit.</p>
            <p>{b.note} Test sends in Autopilot cost nothing and are not counted. Left this month: <MoneyUsd usd={b.month.remainingUsd} />.</p>
          </HowCounted>
        </Card>
        <section aria-labelledby="groups" className="min-w-0 py-2">
          <h2 id="groups" className="text-xl font-semibold">What is working so far</h2>
          <p className="mt-1 text-base text-muted">{r.learning.note}</p>
          <div className="mt-3" role="group" aria-label="Things worth a look">
            <h3 className="font-medium">Things worth a look</h3>
            {r.observations.length === 0 ? <p className="mt-1 text-base text-muted">Nothing stands out yet.</p> : (
              <ul className="mt-1 grid gap-3">{r.observations.map((o) => <li key={o.id} className="rounded-md border border-line p-3 text-base"><p>{o.statement}</p><p className="mt-1 text-sm text-muted">{o.reviewHint}</p><details className="mt-1 text-sm"><summary className="min-h-11 cursor-pointer">Why this is not proof</summary><ul className="mt-1 grid gap-1 text-muted">{o.caveats.map((c) => <li key={c}>{c}</li>)}</ul></details></li>)}</ul>
            )}
          </div>
          <div className="grid gap-x-8 sm:grid-cols-2">
          {([["By business type", r.groups.byCategory], ["By where we found them", r.groups.bySource]] as const).map(([label, rows]) => rows.length > 0 && (
            <div key={label} className="mt-4 min-w-0">
              <h3 className="mb-2 font-medium">{label}: reply rate</h3>
              <BarCompare title={`${label}, reply rate`} minimum={0} rows={rows.every((g) => g.responded.rate !== null) ? rows.map((g) => ({ label: label === "By business type" ? humanCategory(g.label) : g.label, value: Math.round((g.responded.rate ?? 0) * 100), note: "%" })) : []} notEnough="Not enough data to compare these groups yet." />
              <details className="mt-1 text-sm"><summary className="inline-flex min-h-11 cursor-pointer items-center text-accent underline decoration-accent/40 underline-offset-4">See the {label.toLowerCase().replace(/^by /, "")} table</summary>{groupTable(label, rows)}</details>
            </div>
          ))}
          </div>
          <HowCounted>
            <p>A group is mentioned only when at least 30 businesses and 5 outcomes back it and its rate is at least twice, or at most half, the overall rate.</p>
            <p>These are patterns in what you recorded. They do not change any Autopilot setting; you decide.</p>
          </HowCounted>
        </section>


        </div>
      </div>
    </>
  );
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="results" role={org.role} />
      {nothingRecorded ? (
        <>
          <EmptyState title="Nothing to report yet" illustration="results-empty" headingLevel={2} action={<a className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4" href={`/orgs/${orgId}/scout/radar`}>Open Opportunities</a>}>Once a scan finds businesses, record what happened with each one. Money, customers and replies will appear here, and nothing is estimated.</EmptyState>
          <details className="mt-6 rounded-[var(--radius-card)] border border-line bg-surface p-5">
            <summary className="flex min-h-11 cursor-pointer items-center text-base font-medium">Show the full report anyway (every figure is zero or not measured)</summary>
            <div className="mt-4">{report}</div>
          </details>
        </>
      ) : report}
    </div>
  );
}
