import { getBusinessProfile, listOpportunities, listSignals, planSummary, queryLeads, type Classification, type FinderRow, type StoredIntelligence } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton } from "../../../../actions";
import { Empty, inputCls, PageTitle, When } from "../../../../ui";
import { DemoBadge, ScoutTabs, StageBadge, UpgradeNotice } from "../parts";
import { CLASS_HELP, CLASS_LABEL, ClassBadge, latestSignal, PriorityBadge, ScoreChips } from "../intelligence-ui";

export const dynamic = "force-dynamic";

const STAGES = ["prospect", "engaged", "qualified", "opportunity", "disqualified"] as const;
const CLASSES: Classification[] = ["hot", "warm", "nurture", "new", "unqualified"];
type SP = Record<string, string | undefined>;
const num = (v?: string) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : undefined);
const MAX_LOADED = 500;
/** Query params can repeat (?a=1&a=2 arrives as an array). Take the first value, as a string, capped in length. */
const clean = (raw: Record<string, string | string[] | undefined>): SP =>
  Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, (Array.isArray(v) ? v[0] : v)?.slice(0, 80)]));

export default async function ScoutPage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { orgId } = await params;
  const sp = clean(await searchParams);
  const { userId, isManager, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="Every lead, ranked by evidence rather than fit alone. Lead Finder never contacts anyone.">Leads and scores</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;

  const stage = STAGES.includes(sp.stage as (typeof STAGES)[number]) ? (sp.stage as (typeof STAGES)[number]) : undefined;
  const cls = CLASSES.includes(sp.class as Classification) ? (sp.class as Classification) : undefined;
  const [profile, all, signals] = await Promise.all([
    getBusinessProfile({ actorUserId: userId, orgId }),
    listOpportunities({ actorUserId: userId, orgId, limit: MAX_LOADED }),
    listSignals({ actorUserId: userId, orgId, limit: 1 }),
  ]);
  const rows: FinderRow[] = all
    .filter((o) => !stage || o.stage === stage)
    .map((o) => {
      const stored = (o.explanation as { intelligence?: StoredIntelligence }).intelligence ?? null;
      // A person ruling a lead out always wins over the computed class.
      const intelligence = stored && o.stage === "disqualified" ? { ...stored, classification: "unqualified" as const, priority: 1, nextAction: "No action. A person ruled this lead out." } : stored;
      return { id: o.id, stage: o.stage, vertical: o.vertical, updatedAt: o.updatedAt, intelligence, prospect: { name: o.prospect.name, city: o.prospect.city, county: o.prospect.county, state: o.prospect.state } };
    });
  const byId = new Map(all.map((o) => [o.id, o]));
  const result = queryLeads(rows, {
    // Unqualified leads stay out of the default list but are always counted and one click away.
    classification: cls ? [cls] : stage ? undefined : CLASSES.filter((c) => c !== "unqualified"),
    industry: sp.industry || undefined,
    location: sp.location,
    minIcp: num(sp.minIcp), minIntent: num(sp.minIntent), minContactability: num(sp.minContact), minOpportunity: num(sp.minOverall),
    freshDays: num(sp.fresh),
    source: sp.source,
    contactStatus: (["suppressed", "consent_recorded", "no_permission"] as const).find((c) => c === sp.contact),
    page: num(sp.page) !== undefined ? Math.trunc(num(sp.page)!) : undefined, pageSize: 25,
  });
  const verticals = [...new Set(all.map((o) => o.vertical))];
  const oppLimit = plan.plan.limits["scout.opportunities"];
  const ready = profile?.status === "reviewed";
  const keep = (over: SP) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...sp, ...over })) if (v) q.set(k, v);
    const s = q.toString();
    return s ? `?${s}` : "?";
  };
  const filtered = Object.entries(sp).some(([k, v]) => v && k !== "page" && k !== "selected");
  const advancedOpen = ["minIcp", "minIntent", "minContact", "minOverall", "fresh", "source", "contact", "industry"].some((k) => sp[k]);
  const selectedRow = sp.selected ? result.items.find((r) => r.id === sp.selected) ?? rows.find((r) => r.id === sp.selected) : undefined;
  const selected = selectedRow ? byId.get(selectedRow.id) : undefined;
  const placeOf = (o: (typeof all)[number], county = false) => [o.prospect.city, county && o.prospect.county && `${o.prospect.county} Co.`, o.prospect.state].filter(Boolean).join(", ");
  const sizeNote = all.length >= MAX_LOADED;

  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="feed" role={org.role} />
      {!ready && (
        <div role="status" className="mb-4 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-base">
          {profile ? "Your business profile is a draft." : "Set up your business profile first."} Lead Finder won&apos;t scan until a manager reviews it.{" "}
          <a className="underline" href={`/orgs/${orgId}/scout/setup`}>Go to setup</a>
        </div>
      )}
      {sizeNote && <p role="status" className="mb-3 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-base">Showing your {MAX_LOADED} most relevant leads. Counts and filters cover only those. Narrow the service area or rule out old leads to see the rest.</p>}

      <div className={selected ? "hidden xl:block" : ""}>
        <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {CLASSES.map((c) => (
            <a key={c} href={cls === c ? keep({ class: undefined, page: undefined, selected: undefined }) : keep({ class: c, page: undefined, selected: undefined })} title={CLASS_HELP[c]} aria-current={cls === c ? "true" : undefined}
              className={`flex min-h-11 items-baseline gap-2 rounded-md border px-3 py-2 hover:bg-soft ${cls === c ? "border-accent bg-accent-soft" : "border-line"}`}>
              <span className="text-xl font-semibold tabular-nums">{result.counts[c]}</span>
              <span className="text-base text-muted">{CLASS_LABEL[c]}</span>
            </a>
          ))}
        </div>
        <details className="mb-4 rounded-md border border-line" open={advancedOpen}>
          <summary className="flex min-h-11 cursor-pointer items-center px-3 text-base font-medium">Filter leads{filtered ? " (active)" : ""}</summary>
          <form method="get" className="grid grid-cols-1 gap-3 border-t border-hairline p-3 text-base sm:grid-cols-2 xl:grid-cols-3" aria-label="Filter leads">
            {cls && <input type="hidden" name="class" value={cls} />}
            {stage && <input type="hidden" name="stage" value={stage} />}
            <label className="flex flex-col gap-1">Location<input className={inputCls} name="location" defaultValue={sp.location ?? ""} placeholder="City, county or state" /></label>
            <label className="flex flex-col gap-1">Industry
              <select className={inputCls} name="industry" defaultValue={sp.industry ?? ""}><option value="">All</option>{verticals.map((v) => <option key={v} value={v}>{v.replace(/_/g, " ")}</option>)}</select>
            </label>
            <label className="flex flex-col gap-1">Contact status
              <select className={inputCls} name="contact" defaultValue={sp.contact ?? ""}><option value="">Any</option><option value="consent_recorded">Permission recorded</option><option value="no_permission">No permission</option><option value="suppressed">Do not contact</option></select>
            </label>
            <label className="flex flex-col gap-1">Source<input className={inputCls} name="source" defaultValue={sp.source ?? ""} placeholder="e.g. NOAA" /></label>
            <label className="flex flex-col gap-1">Signal within (days)<input className={inputCls} type="number" min={0} name="fresh" defaultValue={sp.fresh ?? ""} /></label>
            <label className="flex flex-col gap-1">Min fit<input className={inputCls} type="number" min={0} max={100} name="minIcp" defaultValue={sp.minIcp ?? ""} /></label>
            <label className="flex flex-col gap-1">Min intent<input className={inputCls} type="number" min={0} max={100} name="minIntent" defaultValue={sp.minIntent ?? ""} /></label>
            <label className="flex flex-col gap-1">Min contactability<input className={inputCls} type="number" min={0} max={100} name="minContact" defaultValue={sp.minContact ?? ""} /></label>
            <label className="flex flex-col gap-1">Min overall<input className={inputCls} type="number" min={0} max={100} name="minOverall" defaultValue={sp.minOverall ?? ""} /></label>
            <div className="flex items-end gap-3"><button className="min-h-11 rounded-md bg-accent px-4 text-on-accent" type="submit">Apply</button>{filtered && <a className="inline-flex min-h-11 items-center underline" href="?">Clear</a>}</div>
          </form>
        </details>
      </div>

      <div className="xl:grid xl:grid-cols-[minmax(0,25rem)_minmax(0,1fr)] xl:items-start xl:gap-6">
        <section aria-label="Leads" className={`min-w-0 ${selected ? "hidden xl:block" : ""}`}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{cls ? CLASS_LABEL[cls] : "Open leads"} <span className="text-base font-normal text-muted">{result.total} shown</span></h2>
            <span className="flex flex-wrap items-center gap-3 text-base text-muted">
              {oppLimit !== null && <span>{plan.usage["scout.opportunities"]} of {oppLimit} new this month</span>}
              {ready && <ActionButton path="scout.scan" input={{ orgId }} label="Run a scan" redirectToTask={{ orgId }} variant="primary" />}
            </span>
          </div>
          {result.total === 0 ? (
            <Empty>
              {all.length === 0
                ? signals.length === 0
                  ? "No leads yet and no source data. Nothing is made up: upload a NOAA SPC report in Setup, import your prospect list, then run a scan."
                  : "No leads yet. Import your prospects and run a scan. A lead appears only when real evidence matches it."
                : filtered || cls
                  ? <>No leads match these filters. <a className="underline" href="?">Clear filters</a></>
                  : "Nothing to show."}
            </Empty>
          ) : (
            <>
              <ul className="divide-y divide-hairline overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface xl:max-h-[calc(100vh-15rem)] xl:overflow-y-auto" aria-label="Lead list">
                {result.items.map((r) => {
                  const o = byId.get(r.id)!;
                  const i = r.intelligence;
                  const on = selected?.id === r.id;
                  return (
                    <li key={r.id} className={on ? "border-l-4 border-accent bg-accent-soft" : "border-l-4 border-transparent"}>
                      <a href={keep({ selected: r.id })} aria-current={on ? "true" : undefined} className="flex min-h-11 flex-col gap-1 px-4 py-3 hover:bg-soft">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-base font-medium">{o.prospect.name}</span>
                          {o.demo && <DemoBadge />}
                          <ClassBadge c={i?.classification ?? "new"} />
                          {i?.suppression.blocked && <span className="text-sm font-medium text-danger">Do not contact</span>}
                        </span>
                        <span className="text-sm text-muted">{[placeOf(o), o.vertical.replace(/_/g, " ")].filter(Boolean).join(" · ")}</span>
                        <span className="line-clamp-2 text-sm">{i ? <><span className="text-muted">Next: </span>{i.nextAction}</> : <span className="text-muted">Not yet evaluated. Run a scan.</span>}</span>
                      </a>
                    </li>
                  );
                })}
              </ul>
              {result.pages > 1 && (
                <nav className="mt-4 flex items-center justify-between text-base" aria-label="Pagination">
                  {result.page <= 1 ? <span className="text-muted">Previous</span> : <a className="inline-flex min-h-11 items-center underline" href={keep({ page: String(result.page - 1), selected: undefined })}>Previous</a>}
                  <span className="text-muted">Page {result.page} of {result.pages}</span>
                  {result.page >= result.pages ? <span className="text-muted">Next</span> : <a className="inline-flex min-h-11 items-center underline" href={keep({ page: String(result.page + 1), selected: undefined })}>Next</a>}
                </nav>
              )}
            </>
          )}
        </section>

        {selected && selectedRow ? (
          <LeadPanel orgId={orgId} o={selected} i={selectedRow.intelligence} place={placeOf(selected, true)} back={keep({ selected: undefined })} />
        ) : (
          <aside aria-label="Lead details" className="hidden rounded-[var(--radius-card)] border border-dashed border-line p-6 text-base text-muted xl:block">
            Choose a lead to see why it matters, what we know and don&apos;t know, and the suggested next step. Filters and your place in the list stay as they are.
          </aside>
        )}
      </div>
      {!isManager && <p className="mt-3 text-base text-muted">Managers change setup and record contact permissions.</p>}
    </div>
  );
}

const WHY: Record<Classification, string> = {
  hot: "This business is a strong match for your customer profile, and there is recent, verified evidence of interest.",
  warm: "This business is a good match and there is some relevant activity. We have not confirmed that it is looking for your services.",
  nurture: "This business matches your customer profile. We haven't found evidence that it is actively looking for your services.",
  new: "There isn't enough information yet to judge how relevant this business is.",
  unqualified: "This lead was ruled out, or it fails a fit rule. No action is suggested.",
};
const PERMISSION: Record<string, string> = { suppressed: "Marked do not contact. Nothing will be sent.", consent_recorded: "Permission to contact is recorded.", no_permission: "No permission to contact is recorded." };

function LeadPanel({ orgId, o, i, place, back }: { orgId: string; o: Awaited<ReturnType<typeof listOpportunities>>[number]; i: StoredIntelligence | null; place: string; back: string }) {
  const sig = latestSignal(i);
  const cls = i?.classification ?? "new";
  return (
    <article aria-labelledby="lead-title" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-1)] sm:p-6 xl:sticky xl:top-20">
      <a href={back} className="mb-3 inline-flex min-h-11 items-center text-base text-accent underline xl:hidden">← Back to leads</a>
      <header>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="lead-title" className="text-xl font-semibold">{o.prospect.name}</h2>
          {o.demo && <DemoBadge />}
        </div>
        <p className="mt-1 text-base text-muted">{[place, o.vertical.replace(/_/g, " ")].filter(Boolean).join(" · ")}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2"><ClassBadge c={cls} /><StageBadge stage={o.stage} />{i && <PriorityBadge n={i.priority} />}</div>
      </header>

      <section aria-labelledby="lp-why" className="mt-5">
        <h3 id="lp-why" className="text-base font-semibold">Why it matters</h3>
        <p className="mt-1 text-base">{WHY[cls]}</p>
        {i && i.reasons.length > 0 && <ul className="mt-2 ml-5 list-disc text-base text-muted">{i.reasons.slice(0, 3).map((r) => <li key={r}>{r}</li>)}</ul>}
      </section>

      <section aria-labelledby="lp-next" className="mt-5 rounded-md border border-line p-4">
        <h3 id="lp-next" className="text-base font-semibold">Suggested next step</h3>
        <p className="mt-1 text-base">{i ? i.nextAction : "Run a scan to evaluate this lead."}</p>
        <dl className="mt-2 grid gap-1 text-sm text-muted">
          <div><dt className="inline">Approval: </dt><dd className="inline">Lead Finder never contacts anyone. Any outreach is your decision.</dd></div>
          <div><dt className="inline">Contact permission: </dt><dd className="inline">{i ? PERMISSION[i.contactStatus] ?? "Not recorded." : "Not recorded."}</dd></div>
        </dl>
      </section>

      <section aria-labelledby="lp-know" className="mt-5 grid gap-4 sm:grid-cols-2">
        <div>
          <h3 id="lp-know" className="text-base font-semibold">What is on record</h3>
          <p className="mt-1 text-base text-muted">{sig ? `${sig.kind.replace(/_/g, " ")} · ${sig.source}` : "No counted signal in the window."}</p>
          {sig && <p className="text-sm text-muted"><When date={sig.at} /></p>}
        </div>
        <div>
          <h3 className="text-base font-semibold">What we don&apos;t know</h3>
          <p className="mt-1 text-base text-muted">{i ? `Confidence is ${i.confidence}; ${i.dataCoverage}% of the details are filled in.` : "Not yet evaluated."}</p>
          {i?.warnings.slice(0, 2).map((w) => <p key={w} className="text-sm text-muted">{w}</p>)}
        </div>
      </section>

      <details className="mt-5 border-t border-hairline pt-3">
        <summary className="flex min-h-11 cursor-pointer items-center text-base font-medium text-accent">Scoring detail</summary>
        <div className="mt-2"><ScoreChips i={i} /></div>
        {i && <p className="mt-2 text-sm text-muted">Heuristic scores from fixed rules. They prioritise attention; they are not a probability of closing.</p>}
      </details>

      <a href={`/orgs/${orgId}/scout/opportunities/${o.id}`} className="mt-4 inline-flex min-h-11 items-center rounded-full bg-accent px-5 text-base font-medium text-on-accent">Open full record</a>
    </article>
  );
}
