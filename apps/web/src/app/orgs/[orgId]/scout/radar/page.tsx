import { RememberSelected, RestoreRowFocus } from "./focus";
import Link from "next/link";
import { getBusinessProfile, getRadar, listOutcomeEntries, planSummary, type RadarItem, type RadarState } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton } from "../../../../actions";
import { Badge, Card, chipFor, inputCls, PageTitle, buttonCls, StatusChip } from "../../../../ui";
import { FocusHeading } from "../focus";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { BasisTag, ContactAuthorization, FindingList, NextAction, ResearchStatus, Section, StateNotice, type Finding } from "../record-parts";
import { vocabFor } from "../vocab";
import { ImportPanel } from "./import-panel";
import { OutcomePanel } from "./outcome-panel";
import { Illustration } from "../../../../illustrations";
import { Icon } from "../../icons";

export const dynamic = "force-dynamic";
export const metadata = { title: "Opportunities" };

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "never");
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.slice(0, 80);
const DONE = new Set(["completed", "incomplete", "outdated"]);
/** Every discovery situation the data can express, each saying what happened and what to do. */
const EMPTY: Record<string, { title: string; what: string; why: string; next: string; warn?: boolean }> = {
  storage_off: { title: "Discovery is not switched on for this workspace", what: "Discovery finds businesses near you that match your plan.", why: "It is off here, so nothing is being scanned.", next: "This preview's database does not include the discovery tables yet, so scanning and loading results are both unavailable here." },
  no_scan_yet: { title: "No scan has been run yet", what: "A scan looks for businesses near you that match your plan.", why: "None has finished, so there is nothing to show.", next: "Review your plan in Strategy, then have an administrator load or start a scan." },
  scan_running: { title: "A scan is running", what: "Results appear here when it finishes.", why: "This page shows finished results only, never partial ones.", next: "Check back in a few minutes." },
  scan_failed_no_results: { title: "The scan did not complete", what: "No results were produced, so nothing is shown.", why: "Nothing is wrong with your account.", next: "Read the reason in the status above, then ask for another scan.", warn: true },
  scan_ok_none_found: { title: "The scan finished and found no matching businesses", what: "That is a real result, not an error.", why: "The business types in your plan exist, but none were listed near you in this data release.", next: "Widen your service area or business types in Strategy." },
};

export default async function RadarPage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { orgId } = await params;
  const sp = Object.fromEntries(Object.entries(await searchParams).map(([k, v]) => [k, one(v)])) as Record<string, string | undefined>;
  const { userId, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="Businesses near you that match your plan, and why. We never contact anyone from this page.">Opportunities</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;
  const [radar, profile]: [RadarState, Awaited<ReturnType<typeof getBusinessProfile>>] = await Promise.all([getRadar({ actorUserId: userId, orgId, q: sp.q, offset: Number(sp.offset) > 0 ? Math.floor(Number(sp.offset)) : 0, include: sp.selected }), getBusinessProfile({ actorUserId: userId, orgId })]);
  const canAct = org.role !== "viewer";
  const entries = canAct && sp.selected ? await listOutcomeEntries({ actorUserId: userId, orgId, entityId: sp.selected }) : [];   // only the business being looked at
  const all = radar.items.filter((i) => i.ownerState !== "dismissed");
  const items = all.filter((i) =>   // the search itself already ran over every business; these narrow the page that was loaded

    (!sp.category || i.categoryLabel === sp.category) &&
    (!sp.show || (sp.show === "new" ? i.isNew : i.ownerState === sp.show)) &&
    (!sp.research || (sp.research === "done" ? DONE.has(i.research.state) : !DONE.has(i.research.state))));
  const selected = sp.selected ? items.find((i) => i.id === sp.selected) : undefined;
  const keep = (over: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...sp, ...over })) if (v) u.set(k, v);
    const t = u.toString();
    return t ? `?${t}` : "?";
  };
  const PAGE = 200;
  const paged = radar.window.offset > 0 || radar.window.matching > PAGE;
  const filtered = Boolean(sp.q || sp.category || sp.show || sp.research);
  const v = vocabFor((radar.strategy as { business?: string } | null)?.business, profile?.services, profile?.idealCustomer);
  const failedLatest = radar.lastScan?.status === "failed";
  // A scan problem is never moved out of sight: it shows next to whatever the page leads with.
  const scanProblem = radar.lastScan?.detail ? <p role="status" className="mt-3 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-base">{radar.lastScan.detail}</p> : null;
  const hasList = all.length > 0 || filtered;
  // Scan details. With businesses to show they sit under the list; with none, they are the main content and stay on top.
  const scanStatus = (
    <section aria-labelledby="scan-status" className={`${hasList ? "mt-8" : "mb-6"} rounded-[var(--radius-card)] border border-line bg-surface p-5 sm:p-6`}>
      <h2 id="scan-status" className={hasList ? "text-lg font-semibold" : "text-xl font-semibold"}>{hasList ? "Scan status" : radar.headline}</h2>
      <dl className="mt-3 grid gap-x-8 gap-y-2 text-base sm:grid-cols-2">
        <div><dt className="text-muted">Last scan</dt><dd>{radar.lastScan ? `${radar.lastScan.status === "failed" ? "Did not complete" : radar.lastScan.status === "running" ? "Running now" : "Finished"} · ${fmt(radar.lastScan.finishedAt ?? radar.lastScan.startedAt)}` : "None"}</dd></div>
        <div><dt className="text-muted">Last successful scan</dt><dd>{radar.lastSuccess ? `${fmt(radar.lastSuccess.finishedAt ?? radar.lastSuccess.startedAt)}${radar.lastSuccess.release ? ` · data release ${radar.lastSuccess.release}` : ""}` : "None yet"}</dd></div>
        <div><dt className="text-muted">What changed</dt><dd>{radar.changes || "Nothing to compare yet."}</dd></div>
        <div><dt className="text-muted">Watching</dt><dd>{radar.monitoring.text}</dd></div>
      </dl>
      {!hasList && scanProblem}
      <div className="mt-4">
        <button type="button" disabled aria-describedby="scan-help" className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base text-muted opacity-70">Start a scan</button>
        <p id="scan-help" className="mt-2 max-w-[65ch] text-sm text-muted">Starting a scan from this page needs the hosted data connection, which is not set up yet. Until then your administrator can load a finished scan.</p>
      </div>
    </section>
  );
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="radar" role={org.role} />
      {hasList ? (
        <section aria-labelledby="radar-headline" className="mb-4">
          <h2 id="radar-headline" className="text-xl font-semibold">{radar.headline}</h2>
          <p className="mt-1 text-base text-muted">Last scan: {radar.lastScan ? `${radar.lastScan.status === "failed" ? "did not complete" : radar.lastScan.status === "running" ? "running now" : "finished"} · ${fmt(radar.lastScan.finishedAt ?? radar.lastScan.startedAt)}` : "none"}. <a className="inline-flex min-h-6 items-center text-accent underline underline-offset-4" href="#scan-status">Scan status</a></p>
          {scanProblem}
        </section>
      ) : scanStatus}

      {radar.emptyState && (() => { const e = EMPTY[radar.emptyState]!; return <StateNotice tone={e.warn ? "warn" : "neutral"} title={e.title} what={e.what} why={e.why} next={e.next} art={e.warn ? undefined : <Illustration name="leads-empty" />} />; })()}

      {hasList && (
        <>
          <section aria-label="Summary" className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-base text-muted">
            <span><strong className="font-semibold tabular-nums text-ink">{radar.counts.total}</strong> {paged ? "in total" : "showing"}</span>
            {radar.counts.fresh > 0 && <span>{radar.counts.fresh} new</span>}
            {radar.counts.saved > 0 && <span>{radar.counts.saved} saved</span>}
            {radar.counts.monitoring > 0 && <span>{radar.counts.monitoring} watched</span>}
            {radar.counts.dismissed > 0 && <span>{radar.counts.dismissed} hidden (marked not relevant)</span>}
          </section>
          {paged && (
            <nav aria-label="Pages of businesses" className={`mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-base ${selected ? "hidden xl:flex" : ""}`}>
              <p className="text-muted">{radar.window.matching === 0 ? "No businesses match this search." : <>Showing <span className="tabular-nums">{radar.window.offset + 1}–{radar.window.offset + radar.window.returned}</span> of <span className="tabular-nums">{radar.window.matching}</span>{sp.q ? " matching" : ""} businesses, ranked new first, then nearest. The search covers all {radar.window.totalAccepted}; the type, show and research filters narrow only this page.</>}</p>
              {radar.window.offset > 0 && <Link href={keep({ offset: radar.window.offset - PAGE > 0 ? String(radar.window.offset - PAGE) : undefined, selected: undefined })} className="inline-flex min-h-11 items-center text-accent underline">Previous {PAGE}</Link>}
              {radar.window.offset + PAGE < radar.window.matching && <Link href={keep({ offset: String(radar.window.offset + PAGE), selected: undefined })} className="inline-flex min-h-11 items-center text-accent underline">Next {PAGE}</Link>}
            </nav>
          )}
          <div className={selected ? "hidden xl:block" : ""}>
            <form method="get" role="search" aria-label="Search businesses found" className="mb-4 flex flex-col gap-3">
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-base">Search<input className={inputCls} name="q" defaultValue={sp.q ?? ""} placeholder="Name, place or type" /></label>
                <div className="flex items-end gap-3"><button className={buttonCls} type="submit">Apply</button>{filtered && <a className="inline-flex min-h-11 items-center underline" href="?">Clear</a>}</div>
              </div>
              {/* The narrowing filters are folded away until used; open whenever one is set, so an active filter is never hidden. */}
              <details open={Boolean(sp.category || sp.show || sp.research)} className="group">
                <summary className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-base font-medium text-accent">
                  Filter by type, status or research{sp.category || sp.show || sp.research ? <span className="font-normal text-muted"> (on)</span> : null}
                </summary>
                <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="flex flex-col gap-1 text-base">Business type
                    <select className={inputCls} name="category" defaultValue={sp.category ?? ""}><option value="">All</option>{radar.counts.byCategory.map((c) => <option key={c.label} value={c.label}>{c.label} ({c.count})</option>)}</select></label>
                  <label className="flex flex-col gap-1 text-base">Show
                    <select className={inputCls} name="show" defaultValue={sp.show ?? ""}><option value="">All</option><option value="new">New</option><option value="saved">Saved</option><option value="monitoring">Watching</option></select></label>
                  <label className="flex flex-col gap-1 text-base">Research
                    <select className={inputCls} name="research" defaultValue={sp.research ?? ""}><option value="">Any</option><option value="done">Researched</option><option value="open">Not researched or unfinished</option></select></label>
                </div>
              </details>
            </form>
          </div>
          <div className="xl:grid xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] xl:items-start xl:gap-6">
            <section aria-label="Businesses" className={`min-w-0 ${selected ? "hidden xl:block" : ""}`}>
              {!selected && <RestoreRowFocus />}
              {items.length === 0 ? <StateNotice title="No businesses match these filters" why="Nothing was removed. The filters are narrowing the list." next={<a className="underline" href="?">Clear filters</a>} /> : (
                <ul className="divide-y divide-hairline overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface xl:max-h-[calc(100vh-14rem)] xl:overflow-y-auto" aria-label="Businesses found">
                  {items.map((i) => <Row key={i.id} i={i} on={selected?.id === i.id} href={keep({ selected: i.id })} />)}
                </ul>
              )}
            </section>
            {selected ? <Panel i={selected} orgId={orgId} canAct={canAct} entries={entries.filter((e) => e.entityId === selected.id)} back={keep({ selected: undefined })} noun={v.relevanceNote} />
              : <aside aria-label="Business details" className="hidden rounded-[var(--radius-card)] border border-dashed border-line p-6 text-base text-muted xl:sticky xl:top-6 xl:flex xl:items-center xl:gap-4"><span aria-hidden className="inline-flex size-12 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent"><Icon name="arrow" className="h-6 w-6 rotate-180" /></span><span>Choose a business to see why it matches, what research found, the evidence and the suggested next step. Your search and filters stay as they are.</span></aside>}
          </div>
          <div className={selected ? "hidden xl:block" : ""}>{scanStatus}</div>
        </>
      )}

      <details className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-5">
        <summary className="flex min-h-11 cursor-pointer items-center text-base font-medium">Where these businesses come from, and your plan</summary>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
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
              <p className="mt-2 text-sm text-muted">{failedLatest ? "The latest scan failed, so the businesses above come from the last successful scan." : `Businesses found are public listings that match your plan. Leads and scores covers prospects you imported, ranked by evidence.`}</p>
            </Card>
          )}
        </div>
      </details>
      {canAct && radar.storage !== "not_enabled" && (
        <details className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-5">
          <summary className="cursor-pointer text-base font-medium">Load results from a file (for testing discovery)</summary>
          <div className="mt-4"><ImportPanel orgId={orgId} /></div>
        </details>
      )}
    </div>
  );
}

const BLOCK: Record<string, string> = { communication_not_authorized: "Communication is not authorized.", no_contact_found: "No contact details were found." };
const STATE_TAG: Record<RadarItem["ownerState"], string | null> = { new: null, saved: "Saved", monitoring: "Watching", dismissed: null };

function Row({ i, on, href }: { i: RadarItem; on: boolean; href: string }) {
  return (
    <li className={on ? "border-l-4 border-accent bg-accent-soft" : "border-l-4 border-transparent"}>
      <Link href={href} scroll={false} aria-current={on ? "true" : undefined} className="flex min-h-11 flex-col gap-1 px-4 py-3 hover:bg-soft">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-base font-medium">{i.name}</span>
          {i.isNew && <StatusChip status="new" />}
          {STATE_TAG[i.ownerState] && <StatusChip status={chipFor(STATE_TAG[i.ownerState]!)}>{STATE_TAG[i.ownerState]}</StatusChip>}
        </span>
        <span className="text-sm text-muted">{i.categoryLabel} · {i.place}{i.distanceMiles !== null ? ` · ${i.distanceMiles} miles` : ""}</span>
        <span className="text-sm">{i.research.text}</span>
        <span className="text-sm"><span className="text-muted">Suggested next step: </span>{i.recommendation.label}</span>
        <span className="text-sm text-muted">{i.contact.authorizationText}</span>
      </Link>
    </li>
  );
}

const ACTION_VARIANT = { research_requested: "primary", saved: "quiet", monitoring: "quiet", dismissed: "quiet" } as const;

function Panel({ i, orgId, canAct, entries, back, noun }: { i: RadarItem; orgId: string; canAct: boolean; entries: Awaited<ReturnType<typeof listOutcomeEntries>>; back: string; noun: (c: string) => string }) {
  const r = i.research;
  const findings: Finding[] = [
    ...r.documentedDemand.map((d) => ({ claim: d.text, basis: "claimed" as const, source: d.source, sourceName: d.source ? "Source page" : "Source not given", limit: "A source says this. It has not been checked, and it does not confirm a current need." })),
    ...r.facts.map((f) => ({ claim: f.text, basis: f.kind === "Seen on the page" ? ("observed" as const) : ("claimed" as const), source: f.source, sourceName: "Page", date: f.freshness, limit: f.usable ? null : "Marked not usable as evidence." })),
  ];
  const attrs = findings.length;
  return (
    <article aria-labelledby="biz-title" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-raised)] sm:p-6 xl:sticky xl:top-6 xl:max-h-[calc(100dvh-3rem)] xl:overflow-y-auto">
      <Link href={back} scroll={false} className="mb-3 inline-flex min-h-11 items-center text-base text-accent underline xl:hidden">← Back to businesses</Link>
      <header>
        <RememberSelected id={i.id} />
        <FocusHeading id="biz-title" className="break-words text-xl font-semibold">{i.name}</FocusHeading>
        <p className="mt-1 text-base text-muted">{i.categoryLabel} · {i.place}{i.distanceMiles !== null ? ` · ${i.distanceMiles} miles away` : ""}</p>
        <div className="mt-2 flex flex-wrap gap-2">{i.isNew && <StatusChip status="new" />}{STATE_TAG[i.ownerState] && <StatusChip status={chipFor(STATE_TAG[i.ownerState]!)}>{STATE_TAG[i.ownerState]}</StatusChip>}</div>
      </header>

      <Section id="b-why" title="Why it may be relevant">
        <p className="text-base">{i.whyItMatters}</p>
        <p className="mt-2 text-base text-muted">{noun(i.categoryLabel)}</p>
        <p className="mt-2 text-base"><span className="text-muted">Signs of interest: </span>{i.interest}</p>
      </Section>

      <Section id="b-next" title="Next best action">
        <NextAction
          label={i.recommendation.label}
          why={i.recommendation.why}
          evidence={r.state === "completed" || r.state === "incomplete" ? "The research below." : "The public listing only. No research has finished."}
          availability={canAct ? (i.nextActions.length > 0 ? `Yes: ${i.nextActions.map((a) => a.label).join(", ")}.` : "Nothing further to do right now.") : "Viewing only."}
          approval="None needed to save, watch or research. Nothing is sent to the business."
          restrictions={[...i.recommendation.blockedBy.map((b) => BLOCK[b] ?? b.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) + "."), ...(i.recommendation.blockedBy.includes("communication_not_authorized") ? [] : [i.contact.authorizationText])]}
        >
          {canAct && i.nextActions.length > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label={`Actions for ${i.name}`}>
              {i.nextActions.map((a) => <ActionButton key={a.action} path="scout.radarAct" input={{ orgId, entityId: i.id, action: a.action }} label={a.label} variant={ACTION_VARIANT[a.action]} />)}
            </div>
          )}
        </NextAction>
      </Section>

      <Section id="b-research" title="Research findings">
        <ResearchStatus r={r} />
        {r.summary && <p className="mt-3 text-base">{r.summary}</p>}
        {r.cautions.length > 0 && <div role="note" className="mt-3 rounded-[var(--radius-card)] border border-line p-3 text-base"><p className="font-medium">Be careful with this one</p><ul className="ml-5 list-disc">{r.cautions.map((c) => <li key={c}>{c}</li>)}</ul></div>}
        {attrs > 0 && (
          <div className="mt-3 grid gap-4 text-base">
            {r.documentedDemand.length > 0 && <div><p className="font-medium">A source says they are looking for this service</p><FindingList label="Documented demand" items={findings.slice(0, r.documentedDemand.length)} /></div>}
            {r.facts.length > 0 && <div><p className="font-medium">What the business says on its own website</p><FindingList label="Website statements" items={findings.slice(r.documentedDemand.length)} /></div>}
          </div>
        )}
        {r.potential.length > 0 && <div className="mt-3 text-base"><p className="font-medium">Could be relevant, not confirmed</p><ul className="ml-5 list-disc">{r.potential.map((p) => <li key={p}>{p}</li>)}</ul></div>}
        {r.nextStep && <p className="mt-3 text-base"><span className="text-muted">Research suggests: </span>{r.nextStep}</p>}
        {r.cost && <p className="mt-2 text-sm text-muted">{r.cost}</p>}
        {(r.unknowns.length > 0 || i.unknowns.length > 0) && <div className="mt-3 text-base"><p className="font-medium">Not known</p><ul className="mt-1 grid gap-1">{[...r.unknowns, ...i.unknowns].filter((u, k, a) => a.indexOf(u) === k).map((u) => <li key={u} className="flex gap-2"><BasisTag basis="unknown" label="" /><span>{u}</span></li>)}</ul></div>}
      </Section>

      <Section id="b-contact" title="Contact options">
        <ContactAuthorization c={{ found: r.contacts.map((c) => ({ type: c.type, value: c.value })), permission: i.contact.authorization === "suppressed" ? "suppressed" : i.contact.authorization === "authorized" ? "recorded" : "none" }} />
        <p className="mt-2 text-sm text-muted">{i.contact.authorizationText}</p>
      </Section>

      <details className="mt-6 border-t border-hairline pt-3">
        <summary className="flex min-h-11 cursor-pointer items-center text-base font-medium text-accent">Evidence and what we do not know</summary>
        <div className="mt-2 grid gap-3 text-base">
          <p><span className="text-muted">How it matches: </span>{i.relevance}</p>
          <p><span className="text-muted">Source: </span>{i.evidence[0]!.source}{i.evidence[0]!.release ? `, release ${i.evidence[0]!.release}` : ""}{i.evidence[0]!.license ? `, licence ${i.evidence[0]!.license}` : ""}. {i.evidence[0]!.likelihoodNote}</p>
          <div><span className="text-muted">Still unknown:</span><ul className="ml-5 list-disc">{i.unknowns.map((u) => <li key={u}>{u}</li>)}</ul></div>
        </div>
      </details>
      {canAct && <div className="mt-3"><OutcomePanel orgId={orgId} entityId={i.id} name={i.name} entries={entries} /></div>}
    </article>
  );
}
