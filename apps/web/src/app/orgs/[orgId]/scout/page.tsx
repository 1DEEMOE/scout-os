import { redirect } from "next/navigation";
import { getBusinessProfile, getDailySummary, getRadar, getRevenueReport, listOpportunities, planSummary, queryLeads, type Classification, type FinderRow, type StoredIntelligence } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Card, EmptyState, heroButtonCls, PageTitle } from "../../../ui";
import { ClassBadge, CLASS_LABEL } from "./intelligence-ui";
import { DemoBadge, ScoutTabs, UpgradeNotice } from "./parts";

export const metadata = { title: "Lead Finder" };
export const dynamic = "force-dynamic";

const CLASSES: Classification[] = ["hot", "warm", "nurture", "new", "unqualified"];
const BAR: Record<Classification, string> = { hot: "var(--chart-5)", warm: "var(--chart-2)", nurture: "var(--chart-1)", new: "var(--chart-3)", unqualified: "var(--chart-4)" };
const LEGACY_FILTERS = ["stage", "class", "industry", "location", "minIcp", "minIntent", "minContact", "minOverall", "fresh", "source", "contact", "page", "selected"];
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default async function ScoutOverview({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { orgId } = await params;
  const sp = await searchParams;
  // The lead list used to live at this address. Old links and bookmarks keep working.
  if (LEGACY_FILTERS.some((k) => sp[k] !== undefined)) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) { const x = Array.isArray(v) ? v[0] : v; if (x) q.set(k, x.slice(0, 80)); }
    redirect(`/orgs/${orgId}/scout/leads${q.size ? `?${q}` : ""}`);
  }
  const { userId, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="Businesses ranked by evidence. Lead Finder never contacts anyone.">Lead Finder</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;

  const [profile, all, radar, day, report] = await Promise.all([
    getBusinessProfile({ actorUserId: userId, orgId }),
    listOpportunities({ actorUserId: userId, orgId, limit: 500 }),
    getRadar({ actorUserId: userId, orgId, limit: 12, visibleOnly: true }),   // counts cover every business; only the top few are listed
    getDailySummary({ actorUserId: userId, orgId }),
    getRevenueReport({ actorUserId: userId, orgId }),
  ]);
  const rows: FinderRow[] = all.map((o) => {
    const stored = (o.explanation as { intelligence?: StoredIntelligence }).intelligence ?? null;
    const intelligence = stored && o.stage === "disqualified" ? { ...stored, classification: "unqualified" as const, priority: 1, nextAction: "No action. A person ruled this lead out." } : stored;
    return { id: o.id, stage: o.stage, vertical: o.vertical, updatedAt: o.updatedAt, intelligence, prospect: { name: o.prospect.name, city: o.prospect.city, county: o.prospect.county, state: o.prospect.state } };
  });
  const byId = new Map(all.map((o) => [o.id, o]));
  const ranked = queryLeads(rows, { classification: CLASSES.filter((c) => c !== "unqualified"), pageSize: 25 });
  const counts = ranked.counts;
  const total = CLASSES.reduce((n, c) => n + counts[c], 0);
  const top = ranked.items.filter((r) => !r.intelligence?.suppression.blocked).slice(0, 3);
  const found = radar.items.filter((i) => i.ownerState !== "dismissed");
  const foundCount = radar.counts.total; const researched = radar.counts.researched;
  const ready = profile?.status === "reviewed";
  const base = `/orgs/${orgId}/scout`;
  const f = report.funnel;
  const recorded = f.responded + f.quoted + f.contacted;
  const strategy = radar.strategy as { business?: unknown; looksFor?: unknown; notCovered?: unknown } | null;

  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="overview" role={org.role} />

      <section aria-labelledby="intel" className="surface-primary mb-6 rounded-[var(--radius-card)] border p-5 sm:p-7">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="intel" className="text-xl font-semibold">Opportunity intelligence</h2>
            <p className="mt-1 text-base text-muted">{total === 0 && foundCount === 0 ? "Nothing has been found yet." : `${total} evaluated lead${total === 1 ? "" : "s"} and ${foundCount} business${foundCount === 1 ? "" : "es"} found near you.`}</p>
          </div>
          <a href={`${base}/leads`} className={heroButtonCls}>Review leads</a>
        </div>
        {total > 0 ? (
          <div className="mt-4">
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-line" role="img" aria-label={`Leads by class: ${CLASSES.filter((c) => counts[c] > 0 && c !== "unqualified").map((c) => `${counts[c]} ${CLASS_LABEL[c]}`).join(", ")}`}>
              {CLASSES.filter((c) => c !== "unqualified" && counts[c] > 0).map((c) => <div key={c} style={{ width: `${(counts[c] / total) * 100}%`, background: BAR[c] }} />)}
            </div>
            <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {CLASSES.filter((c) => c !== "unqualified").map((c) => (
                <li key={c}>
                  <a href={`${base}/leads?class=${c}`} className="flex min-h-11 items-center gap-2 rounded-md px-2 hover:bg-soft">
                    <span aria-hidden className="size-3 shrink-0 rounded-sm" style={{ background: BAR[c] }} />
                    <span className="text-hero-compact font-semibold tnum leading-none">{counts[c]}</span>
                    <span className="text-base text-muted">{CLASS_LABEL[c]}</span>
                  </a>
                </li>
              ))}
            </ul>
            {counts.unqualified > 0 && <p className="mt-1 text-sm text-muted">{counts.unqualified} ruled out, not counted.</p>}
          </div>
        ) : (
          <div className="mt-4"><EmptyState title="No leads yet" illustration="leads-empty" action={ready ? <a className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4" href={`${base}/leads`}>Run a scan from Leads and scores</a> : <a className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4" href={`${base}/setup`}>Start with Setup</a>}>Leads appear here when real evidence matches a business. Nothing is made up.</EmptyState></div>
        )}
        {foundCount > 0 && (
          <p className="mt-4 text-base text-muted">Research has finished for <strong className="font-semibold tabular-nums text-ink">{researched}</strong> of {foundCount} businesses found. <a className="text-accent underline" href={`${base}/radar`}>See businesses found</a></p>
        )}
      </section>

      <div className="mb-6 grid items-start gap-6 lg:grid-cols-2 2xl:grid-cols-3">
        <Card title="Priority actions" icon="spark">
          {top.length === 0 && foundCount === 0 ? <p className="text-base text-muted">No suggested actions yet.</p> : (
            <ul className="divide-y divide-hairline">
              {top.map((r) => {
                const o = byId.get(r.id)!;
                return (
                  <li key={r.id}>
                    <a href={`${base}/leads?selected=${r.id}`} className="flex min-h-11 flex-col gap-1 py-3 hover:text-accent">
                      <span className="flex flex-wrap items-center gap-2"><span className="text-base font-medium">{o.prospect.name}</span>{o.demo && <DemoBadge />}<ClassBadge c={r.intelligence?.classification ?? "new"} /></span>
                      <span className="line-clamp-1 text-sm text-muted">{r.intelligence ? r.intelligence.nextAction : "Run a scan to evaluate this lead."}</span>
                    </a>
                  </li>
                );
              })}
              {found.slice(0, top.length === 0 ? 3 : 1).map((i) => (
                <li key={i.id}>
                  <a href={`${base}/radar`} className="flex min-h-11 flex-col gap-1 py-3 hover:text-accent">
                    <span className="text-base font-medium">{i.name}</span>
                    <span className="line-clamp-1 text-sm text-muted">{i.recommendation.label}. {i.recommendation.why}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          {day.waitingForApproval.text && <p className="mt-3 text-sm text-muted">{day.waitingForApproval.text}</p>}
        </Card>

        <Card title="What you’re looking for" icon="scout" actions={<a className="inline-flex min-h-11 items-center text-base text-accent underline" href={`${base}/onboarding`}>Review plan</a>}>
          {strategy ? (
            <div className="grid gap-2 text-base">
              <p>{String(strategy.business ?? "")}</p>
              {Array.isArray(strategy.looksFor) && strategy.looksFor.length > 0 && <p><span className="text-muted">Looking for: </span>{(strategy.looksFor as string[]).join(", ")}</p>}
              {Array.isArray(strategy.notCovered) && strategy.notCovered.length > 0 && <p className="text-muted">Not covered yet: {(strategy.notCovered as { label: string }[]).map((n) => n.label).join(", ")}.</p>}
            </div>
          ) : <p className="text-base text-muted">No plan yet. <a className="underline" href={`${base}/setup`}>Set up your business profile</a>.</p>}
        </Card>

        <Card title="Engine status" icon="autopilot">
          <dl className="grid gap-2 text-base">
            <div><dt className="text-muted">Last scan</dt><dd>{radar.lastScan ? `${radar.lastScan.status === "failed" ? "Did not complete" : radar.lastScan.status === "running" ? "Running now" : "Finished"} · ${when(radar.lastScan.finishedAt ?? radar.lastScan.startedAt)}` : "None yet"}</dd></div>
            <div><dt className="text-muted">Automation</dt><dd>{day.automation.text}</dd></div>
            {radar.coverage.map((c) => <div key={c.name}><dt className="text-muted">{c.name}</dt><dd>{c.status === "ready" ? "Connected" : c.status === "needs_setup" ? "Needs setup" : "Off"}</dd></div>)}
          </dl>
          <p className="mt-3 text-base"><a className="inline-flex min-h-11 items-center text-accent underline" href={`${base}/autopilot`}>Open Autopilot</a></p>
        </Card>

        <Card title="Recent activity" variant="quiet" icon="clock">
          {day.changes.length === 0 ? <p className="text-base text-muted">Nothing changed in the last 24 hours.</p> : (
            <ul className="grid gap-2">{day.changes.slice(0, 4).map((x) => <li key={x.at + x.detail} className="border-l-2 border-line pl-3 text-base">{x.detail}<span className="block text-sm text-muted">{when(x.at)}</span></li>)}</ul>
          )}
        </Card>
      </div>

      <Card title="Recorded results" icon="results" actions={<a className="inline-flex min-h-11 items-center text-base text-accent underline" href={`${base}/results`}>All results</a>}>
        {f.discovered === 0 || recorded === 0 ? <p className="text-base text-muted">No outcomes recorded yet. Record what happened on a business to see it here.</p> : (
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {([["Businesses found", f.discovered], ["Researched", f.researched], ["Contacted with permission", f.contacted], ["Replied", f.responded]] as const).map(([l, n]) => <div key={l}><dt className="text-base text-muted">{l}</dt><dd className="text-2xl font-semibold tabular-nums" data-numeric>{n}</dd></div>)}
          </dl>
        )}
      </Card>
    </div>
  );
}
