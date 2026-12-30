import { getAutopilot, getContinuous, getDailySummary, getDiscoveryStorage, planSummary } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Card, Empty, Money, PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { StorageOff } from "../storage-off";
import { Capabilities, Rules, type CapabilityRow } from "./control-center";
import { Drafts } from "./drafts";
import { ScheduleForm } from "./schedule-form";
import { capabilityStatus, eventLabel, plainReason, type CapabilityKey } from "./status";
import { StatusMark } from "./status-mark";

export const dynamic = "force-dynamic";
export const metadata = { title: "Autopilot" };
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const cents = (usd: number) => Math.round(usd * 100);
const RUN: Record<string, string> = { succeeded: "Finished", partial: "Finished with a problem", failed: "Failed", skipped: "Skipped", running: "Running" };
const PLAIN: Record<string, string> = {
  discovery: "Finds new businesses on a schedule you set.",
  research: "Reads a business's own public pages in the categories you approve.",
  message_preparation: "Writes a draft for you to review. It never sends anything.",
  communication: "Hands a draft you approved to the sending provider.",
  followup: "Prepares a follow-up draft when an introduction got no reply.",
};

export default async function AutopilotPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="What Nodwright is set up to do for you, what it did, and why. It never contacts anyone.">Autopilot</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;
  if (!(await getDiscoveryStorage({ actorUserId: userId, orgId })).ready) return <div>{title}<ScoutTabs orgId={orgId} active="autopilot" role={org.role} /><StorageOff what="Autopilot" /></div>;
  const [c, d, ap] = await Promise.all([getContinuous({ actorUserId: userId, orgId }), getDailySummary({ actorUserId: userId, orgId }), getAutopilot({ actorUserId: userId, orgId })]);
  const canWork = org.role !== "viewer";
  const canControl = org.role === "owner" || org.role === "admin";
  const now = new Date().getTime();
  const awaiting = ap.drafts.filter((x) => x.status === "prepared" && x.recipient !== null).length;
  const input = { settings: ap.settings, schedule: { enabled: c.schedule.enabled, paused: c.schedule.paused }, hostedScanning: c.hostedActivation, liveSending: ap.liveSending, approvedCategories: ap.settings.approvedCategories.length, draftsAwaiting: awaiting };
  const on: Record<string, boolean> = { discovery: ap.discoveryScheduleOn, research: ap.settings.researchAutomation, message_preparation: ap.settings.messagePreparation, communication: ap.settings.communicationExecution, followup: ap.settings.followupAutomation };
  const rows: CapabilityRow[] = ap.controls.map((k) => {
    const last = ap.events.find((e) => e.control === k.key);
    return { ...k, plain: PLAIN[k.key] ?? k.does, on: !!on[k.key], status: capabilityStatus(k.key as CapabilityKey, input), last: last ? { label: eventLabel(last, ap.liveSending), at: when(last.at), reason: plainReason(last.reason) } : null };
  });
  const enabled = rows.filter((r) => r.on).length;
  const SHOWN = 8;
  const eventItem = (x: (typeof ap.events)[number]) => (
    <li key={x.at + x.action + (x.business ?? "")} className="border-l-2 border-line pl-3 text-base">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><strong>{x.business ?? "Settings"}</strong><StatusMark kind={x.outcome === "performed" ? (ap.liveSending ? "ready" : "test") : x.outcome === "blocked" ? "unavailable" : "off"}>{eventLabel(x, ap.liveSending)}</StatusMark><span className="text-sm text-muted">{when(x.at)}</span></div>
      <p className="text-muted">{plainReason(x.reason)}</p>
    </li>
  );
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="autopilot" role={org.role} />
      {!ap.liveSending && <p role="note" className="mb-6 rounded-md border border-warn/40 bg-warn/5 p-3 text-base"><strong>Test mode.</strong> Live sending does not exist in this release. “Send” hands a draft to a labelled test provider and nothing reaches the business. Anything marked test is not real outreach.</p>}
      <section aria-labelledby="today" className="mb-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 sm:p-6">
        <h2 id="today" className="text-xl font-semibold">The last 24 hours</h2>
        <p role="status" className="mt-2 text-base">{d.automation.text}</p>
        <p className="mt-1 text-base text-muted">{enabled === 0 ? "All five capabilities are off." : `${enabled} of 5 capabilities ${enabled === 1 ? "is" : "are"} switched on.`}{awaiting > 0 ? ` ${awaiting} draft${awaiting === 1 ? "" : "s"} need${awaiting === 1 ? "s" : ""} your decision.` : ""}</p>
        <dl className="mt-3 grid gap-x-8 gap-y-2 text-base sm:grid-cols-2">
          <div><dt className="text-muted">New businesses</dt><dd className="tnum">{d.newBusinesses}</dd></div>
          <div><dt className="text-muted">Research completed</dt><dd className="tnum">{d.researchCompleted}</dd></div>
          <div><dt className="text-muted">Results you recorded</dt><dd className="tnum">{d.outcomesRecorded}</dd></div>
          <div><dt className="text-muted">Spent today</dt><dd><Money cents={cents(d.spend.todayUsd)} /> (held for queued work: <Money cents={cents(d.spend.reservedUsd)} />; left this month: <Money cents={cents(d.spend.remainingMonthUsd)} />)</dd></div>
          <div><dt className="text-muted">Waiting for your approval</dt><dd>{d.waitingForApproval.text}</dd></div>
          <div><dt className="text-muted">Last run</dt><dd>{d.automation.lastRun ? `${RUN[d.automation.lastRun.status] ?? d.automation.lastRun.status} · ${when(d.automation.lastRun.at)}` : "None yet"}</dd></div>
        </dl>
        {d.changes.length === 0 ? <p className="mt-3 text-base text-muted">Nothing changed in the last 24 hours that we could detect.</p> : (
          <div className="mt-3"><h3 className="font-medium">What changed</h3><ul className="mt-1 grid gap-2">{d.changes.map((x) => <li key={x.at + x.detail} className="border-l-2 border-line pl-3 text-base">{x.detail}<span className="block text-sm text-muted">{when(x.at)}</span></li>)}</ul></div>
        )}
        <p className="mt-3 text-sm text-muted">{d.notifications.text}</p>
        <p className="mt-3 text-sm text-muted">How it fits together: a business is found, researched, given a draft you approve, and any result you record comes back into Revenue intelligence. Finding a business is not a sign it will buy.</p>
      </section>

      <div className="mb-4 grid gap-4">
        <Card title="What Autopilot may do"><Capabilities orgId={orgId} settings={ap.settings} rows={rows} canControl={canControl} canWork={canWork} /></Card>
        <Card title="Acquisition rules"><Rules orgId={orgId} settings={ap.settings} categories={ap.categories} exclusions={ap.exclusions} approvalDays={ap.approvalValidDays} canControl={canControl} /></Card>
        <Card title="Drafts and approvals"><Drafts orgId={orgId} drafts={ap.drafts} businesses={ap.businesses} approvalDays={ap.approvalValidDays} liveSending={ap.liveSending} canWork={canWork} now={now} /></Card>
        <Card title="What Autopilot did, and why">
          {ap.events.length === 0 ? <Empty>Nothing has been attempted yet. Every attempt, including ones that were blocked, will be listed here with the reason.</Empty> : (
            <div className="grid gap-2">
              <ol className="grid gap-3">{ap.events.slice(0, SHOWN).map(eventItem)}</ol>
              {ap.events.length > SHOWN && <details><summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-accent underline decoration-accent/40 underline-offset-4">Show {ap.events.length - SHOWN} earlier</summary><ol className="mt-2 grid gap-3">{ap.events.slice(SHOWN).map(eventItem)}</ol></details>}
            </div>
          )}
        </Card>
      </div>

      <details id="advanced" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 sm:p-6">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-xl font-semibold">Advanced settings</summary>
        <p className="mb-4 text-sm text-muted">Scheduled scanning, where businesses come from, and run history. You rarely need these.</p>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Scheduled discovery">
            <p role="note" className="mb-3 rounded-md border border-line p-3 text-sm">{c.activationText}</p>
            <ScheduleForm orgId={orgId} s={c.schedule} canControl={canControl} />
            <p className="mt-3 text-sm text-muted">{c.schedule.enabled && c.schedule.nextRunAt ? `Next run is due ${when(c.schedule.nextRunAt)}, if something is running it.` : "No run is due because scheduling is off."}</p>
          </Card>
          <Card title="Where businesses come from">
            {c.sources.length === 0 ? <Empty>No discovery source has been added yet.</Empty> : <ul className="grid gap-2">{c.sources.map((s) => <li key={s.label} className="text-base"><div className="flex flex-wrap items-center gap-2"><strong>{s.label}</strong><StatusMark kind={s.health === "healthy" ? "ready" : s.health === "never_succeeded" ? "off" : "unavailable"}>{s.health === "healthy" ? "Working" : s.health === "failing" ? "Failing" : s.health === "degraded" ? "Having trouble" : s.health === "stale" ? "Out of date" : "No scan yet"}</StatusMark></div><p className="text-muted">{s.text}{s.lastSuccessAt ? ` Last success ${when(s.lastSuccessAt)}.` : ""}</p></li>)}</ul>}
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
      </details>
    </div>
  );
}
