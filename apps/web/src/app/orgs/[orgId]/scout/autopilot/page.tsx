import { getAutopilot, getContinuous, getDailySummary, planSummary } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Badge, Card, Empty, PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { ControlCenter } from "./control-center";
import { Drafts } from "./drafts";
import { ScheduleForm } from "./schedule-form";

export const dynamic = "force-dynamic";
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const RUN: Record<string, string> = { succeeded: "Finished", partial: "Finished with a problem", failed: "Failed", skipped: "Skipped", running: "Running" };

export default async function AutopilotPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="What Nodwright is set up to do for you, what it did, and why. It never contacts anyone.">Autopilot</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;
  const [c, d, ap] = await Promise.all([getContinuous({ actorUserId: userId, orgId }), getDailySummary({ actorUserId: userId, orgId }), getAutopilot({ actorUserId: userId, orgId })]);
  const canWork = org.role !== "viewer";
  const canControl = org.role === "owner" || org.role === "admin";
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="autopilot" role={org.role} />
      <section aria-labelledby="today" className="mb-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 sm:p-6">
        <h2 id="today" className="text-xl font-semibold">The last 24 hours</h2>
        <p role="status" className="mt-2 text-base">{d.automation.text}</p>
        <dl className="mt-3 grid gap-x-8 gap-y-2 text-base sm:grid-cols-2">
          <div><dt className="text-muted">New businesses</dt><dd>{d.newBusinesses}</dd></div>
          <div><dt className="text-muted">Research completed</dt><dd>{d.researchCompleted}</dd></div>
          <div><dt className="text-muted">Results you recorded</dt><dd>{d.outcomesRecorded}</dd></div>
          <div><dt className="text-muted">Spent today</dt><dd>{usd(d.spend.todayUsd)} (held for queued work: {usd(d.spend.reservedUsd)}; left this month: {usd(d.spend.remainingMonthUsd)})</dd></div>
          <div><dt className="text-muted">Waiting for your approval</dt><dd>{d.waitingForApproval.text}</dd></div>
          <div><dt className="text-muted">Last run</dt><dd>{d.automation.lastRun ? `${RUN[d.automation.lastRun.status] ?? d.automation.lastRun.status} · ${when(d.automation.lastRun.at)}` : "None yet"}</dd></div>
        </dl>
        {d.changes.length === 0 ? <p className="mt-3 text-base text-muted">Nothing changed in the last 24 hours that we could detect.</p> : (
          <div className="mt-3"><h3 className="font-medium">What changed</h3><ul className="mt-1 grid gap-2">{d.changes.map((x) => <li key={x.at + x.detail} className="border-l-2 border-line pl-3 text-base">{x.detail}<span className="block text-sm text-muted">{when(x.at)}</span></li>)}</ul></div>
        )}
        <p className="mt-3 text-sm text-muted">{d.notifications.text}</p>
      </section>

      <div className="mb-4 grid gap-4">
        <Card title="What Autopilot may do">
          <ControlCenter orgId={orgId} settings={ap.settings} controls={ap.controls} categories={ap.categories} discoveryOn={ap.discoveryScheduleOn} liveSending={ap.liveSending} canControl={canControl} canWork={canWork} />
        </Card>
        <Card title="Drafts to review"><Drafts orgId={orgId} drafts={ap.drafts} businesses={ap.businesses} canWork={canWork} /></Card>
        <Card title="What Autopilot did, and why">
          {ap.events.length === 0 ? <Empty>Nothing has been attempted yet. Every attempt, including ones that were blocked, will be listed here with the reason.</Empty> : (
            <ol className="grid gap-2">{ap.events.map((x) => <li key={x.at + x.action + (x.business ?? "")} className="text-base"><div className="flex flex-wrap items-center gap-2"><strong>{x.business ?? "Settings"}</strong><Badge tone={x.outcome === "performed" ? "accent" : x.outcome === "blocked" ? "danger" : "muted"}>{x.outcome === "performed" ? "Done" : x.outcome === "blocked" ? "Blocked" : "Skipped"}</Badge><span className="text-sm text-muted">{when(x.at)}</span></div><p className="text-muted">{x.reason}</p></li>)}</ol>
          )}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Scheduled discovery">
          <p role="note" className="mb-3 rounded-md border border-line p-3 text-sm">{c.activationText}</p>
          <ScheduleForm orgId={orgId} s={c.schedule} canControl={canControl} />
          <p className="mt-3 text-sm text-muted">{c.schedule.enabled && c.schedule.nextRunAt ? `Next run is due ${when(c.schedule.nextRunAt)}, if something is running it.` : "No run is due because scheduling is off."}</p>
        </Card>
        <Card title="Where businesses come from">
          {c.sources.length === 0 ? <Empty>No discovery source has been added yet.</Empty> : <ul className="grid gap-2">{c.sources.map((s) => <li key={s.label} className="text-base"><div className="flex flex-wrap items-center gap-2"><strong>{s.label}</strong><Badge tone={s.health === "healthy" ? "accent" : s.health === "failing" ? "danger" : s.health === "never_succeeded" ? "muted" : "warn"}>{s.health === "healthy" ? "Working" : s.health === "failing" ? "Failing" : s.health === "degraded" ? "Having trouble" : s.health === "stale" ? "Out of date" : "No scan yet"}</Badge></div><p className="text-muted">{s.text}{s.lastSuccessAt ? ` Last success ${when(s.lastSuccessAt)}.` : ""}</p></li>)}</ul>}
        </Card>
        <Card title="Run history">
          {c.runs.length === 0 ? <Empty>No scheduled run has happened. That is expected while nothing runs the schedule.</Empty> : (
            <ol className="grid gap-2">{c.runs.map((r) => <li key={r.at + r.status} className="text-base"><strong>{RUN[r.status] ?? r.status}</strong> · {when(r.at)}<span className="block text-muted">{r.newCount} new, {r.changedCount} changed, {r.refreshQueued} research refreshes queued{r.reason ? `. ${r.reason}` : ""}</span></li>)}</ol>
          )}
        </Card>
        <Card title="What we cannot watch for yet">
          <ul className="grid gap-2">{c.cannotDetect.map((x) => <li key={x.label} className="text-base"><strong>{x.label}</strong><span className="block text-muted">{x.why}</span></li>)}</ul>
          <p className="mt-2 text-sm text-muted">We only report changes we can actually see. A change is not a sign that a business needs your service.</p>
        </Card>
      </div>
    </div>
  );
}
