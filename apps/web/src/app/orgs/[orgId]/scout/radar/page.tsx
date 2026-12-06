import { getRadar, listOutcomeEntries, planSummary, type RadarItem, type RadarState } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton } from "../../../../actions";
import { Badge, Card, Empty, PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { ImportPanel } from "./import-panel";
import { OutcomePanel } from "./outcome-panel";

export const dynamic = "force-dynamic";

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "never");
const EMPTY: Record<string, { title: string; body: string }> = {
  storage_off: { title: "Discovery is not switched on for this workspace yet", body: "When it is, the businesses we find near you will appear here with the reason each one matches. Nothing is being scanned today." },
  no_scan_yet: { title: "No scan has been run yet", body: "Once your plan is reviewed and a scan finishes, the businesses it finds will appear here." },
  scan_running: { title: "A scan is running", body: "Results appear here when it finishes. This page shows only finished results, never partial ones." },
  scan_failed_no_results: { title: "The scan did not complete", body: "No results were produced, so nothing is shown. Nothing is wrong with your account." },
  scan_ok_none_found: { title: "The scan finished and found no matching businesses", body: "That is a real result, not an error. The business types in your plan exist, but none were listed near you in this data release." },
};

export default async function RadarPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="What we found near you, why it matches, and what to do next. We never contact anyone from this page.">Live Opportunity Radar</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;
  const radar: RadarState = await getRadar({ actorUserId: userId, orgId });
  const canAct = org.role !== "viewer";
  const entries = canAct ? await listOutcomeEntries({ actorUserId: userId, orgId }) : [];
  const items = radar.items.filter((i) => i.ownerState !== "dismissed");
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="radar" role={org.role} />
      <section aria-labelledby="radar-status" className="mb-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 sm:p-6">
        <h2 id="radar-status" className="text-xl font-semibold">{radar.headline}</h2>
        <dl className="mt-3 grid gap-x-8 gap-y-2 text-base sm:grid-cols-2">
          <div><dt className="text-muted">Last scan</dt><dd>{radar.lastScan ? `${radar.lastScan.status === "failed" ? "Did not complete" : radar.lastScan.status === "running" ? "Running now" : "Finished"} · ${fmt(radar.lastScan.finishedAt ?? radar.lastScan.startedAt)}` : "None"}</dd></div>
          <div><dt className="text-muted">Last successful scan</dt><dd>{radar.lastSuccess ? `${fmt(radar.lastSuccess.finishedAt ?? radar.lastSuccess.startedAt)}${radar.lastSuccess.release ? ` · data release ${radar.lastSuccess.release}` : ""}` : "None yet"}</dd></div>
          <div><dt className="text-muted">What changed</dt><dd>{radar.changes || "Nothing to compare yet."}</dd></div>
          <div><dt className="text-muted">Watching</dt><dd>{radar.monitoring.text}</dd></div>
        </dl>
        {radar.lastScan?.detail && <p role="status" className="mt-3 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-base">{radar.lastScan.detail}</p>}
        <div className="mt-4">
          <button type="button" disabled aria-describedby="scan-help" className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base text-muted opacity-70">Start a scan</button>
          <p id="scan-help" className="mt-2 max-w-[65ch] text-sm text-muted">Starting a scan from this page needs the hosted data connection, which is not set up yet. Until then your administrator can load a finished scan.</p>
        </div>
      </section>

      {radar.emptyState && <Empty><strong className="block text-ink">{EMPTY[radar.emptyState]!.title}</strong>{EMPTY[radar.emptyState]!.body}</Empty>}

      {items.length > 0 && (
        <>
          <section aria-label="Summary" className="mb-4 flex flex-wrap gap-2">
            <Badge tone="accent">{radar.counts.total} showing</Badge>
            {radar.counts.fresh > 0 && <Badge tone="accent">{radar.counts.fresh} new</Badge>}
            {radar.counts.saved > 0 && <Badge>{radar.counts.saved} saved</Badge>}
            {radar.counts.monitoring > 0 && <Badge>{radar.counts.monitoring} watched</Badge>}
            {radar.counts.dismissed > 0 && <Badge>{radar.counts.dismissed} hidden (marked not relevant)</Badge>}
            {radar.counts.byCategory.map((c) => <Badge key={c.label}>{c.label}: {c.count}</Badge>)}
          </section>
          <ul className="grid gap-4" aria-label="Businesses found">
            {items.map((i) => <Item key={i.id} item={i} orgId={orgId} canAct={canAct} entries={entries.filter((e) => e.entityId === i.id)} />)}
          </ul>
        </>
      )}

      <div className="mt-8 grid gap-4 lg:grid-cols-2">
        <Card title="Where this comes from">
          <ul className="grid gap-3">
            {radar.coverage.map((c) => (
              <li key={c.name} className="text-base">
                <div className="flex flex-wrap items-center gap-2"><strong>{c.name}</strong><Badge tone={c.status === "ready" ? "accent" : "muted"}>{c.status === "ready" ? "Connected" : c.status === "needs_setup" ? "Needs setup" : "Off"}</Badge></div>
                <p className="text-muted">{c.text}{c.lastSuccessAt ? ` Last successful scan: ${fmt(c.lastSuccessAt)}.` : ""}{c.release ? ` Data release ${c.release}.` : ""}</p>
              </li>
            ))}
          </ul>
        </Card>
        {radar.strategy && (
          <Card title="Your plan">
            <p className="text-base">{String(radar.strategy.business ?? "")}</p>
            {Array.isArray(radar.strategy.looksFor) && <p className="mt-2 text-base"><span className="text-muted">Looking for: </span>{(radar.strategy.looksFor as string[]).join(", ")}</p>}
            {Array.isArray(radar.strategy.notCovered) && (radar.strategy.notCovered as { label: string; why: string }[]).length > 0 && <p className="mt-2 text-base text-muted">Not covered: {(radar.strategy.notCovered as { label: string; why: string }[]).map((n) => `${n.label} (${n.why})`).join("; ")}.</p>}
          </Card>
        )}
      </div>
      {canAct && (
        <details className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-5">
          <summary className="cursor-pointer text-base font-medium">Load results from a file (for testing discovery)</summary>
          <div className="mt-4"><ImportPanel orgId={orgId} /></div>
        </details>
      )}
    </div>
  );
}

function ResearchFindings({ r }: { r: RadarItem["research"] }) {
  if (r.summary === null) return null;
  return (
    <details className="mt-3" open={r.state === "completed" || r.state === "incomplete"}>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-base font-medium text-accent">What the research found</summary>
      <div className="mt-2 grid gap-3 text-base">
        <p>{r.summary}</p>
        {r.cautions.length > 0 && <div role="note" className="rounded-[var(--radius-card)] border border-line p-3"><p className="font-medium">Be careful with this one</p><ul className="ml-5 list-disc">{r.cautions.map((c) => <li key={c}>{c}</li>)}</ul></div>}
        {r.documentedDemand.length > 0 && <div><p className="font-medium">A source says they are looking for this service</p><ul className="ml-5 list-disc">{r.documentedDemand.map((d) => <li key={d.text}>{d.text}{d.source ? <> (<a className="text-accent underline" href={d.source} rel="noopener noreferrer">source</a>)</> : null}</li>)}</ul></div>}
        {r.potential.length > 0 && <div><p className="font-medium">Could be relevant, not confirmed</p><ul className="ml-5 list-disc">{r.potential.map((p) => <li key={p}>{p}</li>)}</ul></div>}
        {r.facts.length > 0 && <div><p className="font-medium">What the business says on its own website</p><ul className="grid gap-2">{r.facts.map((f) => <li key={f.text} className="border-l-2 border-line pl-3"><q>{f.text}</q><span className="block text-muted">{f.kind} · {f.freshness} · <a className="text-accent underline" href={f.source} rel="noopener noreferrer">page</a></span></li>)}</ul></div>}
        {r.contacts.length > 0 && <div><p className="font-medium">Contact details found</p><ul className="ml-5 list-disc">{r.contacts.map((c) => <li key={c.value}>{c.value} <span className="text-muted">({c.type})</span></li>)}</ul><p className="text-muted">{r.contacts[0]!.note}</p></div>}
        {r.nextStep && <p><span className="text-muted">Research suggests: </span>{r.nextStep}</p>}
        {r.cost && <p className="text-muted">{r.cost}</p>}
      </div>
    </details>
  );
}

function Item({ item: i, orgId, canAct, entries }: { item: RadarItem; orgId: string; canAct: boolean; entries: Awaited<ReturnType<typeof listOutcomeEntries>> }) {
  return (
    <li className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-raised)] sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">{i.name}</h3>
          <p className="text-base text-muted">{i.place}{i.distanceMiles !== null ? ` · ${i.distanceMiles} miles away` : ""}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {i.isNew && <Badge tone="accent">New</Badge>}
          {i.ownerState === "saved" && <Badge>Saved</Badge>}
          {i.ownerState === "monitoring" && <Badge>Watching</Badge>}
          <Badge>{i.categoryLabel}</Badge>
        </div>
      </div>
      <p className="mt-3 text-base">{i.whyItMatters}</p>
      <dl className="mt-3 grid gap-1 text-base">
        <div><dt className="inline text-muted">Signs of interest: </dt><dd className="inline">{i.interest}</dd></div>
        <div><dt className="inline text-muted">Contact: </dt><dd className="inline">{i.contact.text}</dd></div>
        <div><dt className="inline text-muted">Permission to contact: </dt><dd className="inline">{i.contact.authorizationText}</dd></div>
        <div><dt className="inline text-muted">Research: </dt><dd className="inline">{i.research.text}{i.research.lastResearchedAt ? ` Last researched ${new Date(i.research.lastResearchedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}.` : ""}</dd></div>
        <div><dt className="inline text-muted">Suggested next step: </dt><dd className="inline font-medium">{i.recommendation.label}</dd><dd className="text-muted">{i.recommendation.why}</dd></div>
      </dl>
      <ResearchFindings r={i.research} />
      <details className="mt-3">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-base font-medium text-accent">Evidence and what we do not know</summary>
        <div className="mt-2 grid gap-3 text-base">
          <p><span className="text-muted">How it matches: </span>{i.relevance}</p>
          <p><span className="text-muted">Source: </span>{i.evidence[0]!.source}{i.evidence[0]!.release ? `, release ${i.evidence[0]!.release}` : ""}{i.evidence[0]!.license ? `, licence ${i.evidence[0]!.license}` : ""}. {i.evidence[0]!.likelihoodNote}</p>
          <div><span className="text-muted">Still unknown:</span><ul className="ml-5 list-disc">{i.unknowns.map((u) => <li key={u}>{u}</li>)}</ul></div>
        </div>
      </details>
      {canAct && i.nextActions.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={`Actions for ${i.name}`}>
          {i.nextActions.map((a) => (
            <ActionButton key={a.action} path="scout.radarAct" input={{ orgId, entityId: i.id, action: a.action }} label={a.label} variant={a.action === "dismissed" ? "quiet" : a.action === "research_requested" ? "primary" : "quiet"} />
          ))}
        </div>
      )}
      {canAct && <OutcomePanel orgId={orgId} entityId={i.id} name={i.name} entries={entries} />}
    </li>
  );
}
