import { getBusinessProfile, listOpportunities, listSignals, planSummary, queryLeads, type Classification, type FinderRow, type StoredIntelligence } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton } from "../../../actions";
import { Card, Empty, inputCls, PageTitle, When } from "../../../ui";
import { DemoBadge, ScoutTabs, StageBadge, UpgradeNotice } from "./parts";
import { CLASS_HELP, CLASS_LABEL, ClassBadge, latestSignal, PriorityBadge, ScoreChips } from "./intelligence-ui";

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
  const title = <PageTitle sub="Ranked by evidence, not just fit. Every score is explained. Lead Finder never contacts anyone.">Live Opportunity Engine</PageTitle>;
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
  const filtered = Object.entries(sp).some(([k, v]) => v && k !== "page");

  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="feed" role={org.role} />
      {!ready && (
        <div role="status" className="mb-4 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
          {profile ? "Your business profile is a draft." : "Set up your business profile first."} Lead Finder won&apos;t scan until a manager reviews it.{" "}
          <a className="underline" href={`/orgs/${orgId}/scout/setup`}>Go to setup</a>
        </div>
      )}
      {all.length >= MAX_LOADED && <p role="status" className="mb-3 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm">Showing your {MAX_LOADED} most relevant leads. Counts and filters cover only those. Narrow the service area or rule out old leads to see the rest.</p>}
      <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {CLASSES.map((c) => (
          <a key={c} href={cls === c ? keep({ class: undefined, page: undefined }) : keep({ class: c, page: undefined })} title={CLASS_HELP[c]} className={`rounded-md border p-4 hover:bg-line/30 ${cls === c ? "border-accent" : "border-line"}`}>
            <div className="text-2xl font-semibold tabular-nums">{result.counts[c]}</div>
            <div className="text-sm text-muted">{CLASS_LABEL[c]}</div>
          </a>
        ))}
      </div>
      <p className="mb-3 text-sm text-muted">Hot: strong fit and recent verified intent · Warm: good fit and some activity · Nurture: relevant, no current intent · New: not enough information yet · Unqualified: ruled out or not a fit.</p>
      <form method="get" className="mb-4 grid grid-cols-2 gap-2 rounded-md border border-line p-3 text-sm sm:grid-cols-4 lg:grid-cols-6" aria-label="Filter leads">
        {cls && <input type="hidden" name="class" value={cls} />}
        {stage && <input type="hidden" name="stage" value={stage} />}
        <label className="flex flex-col gap-1">Location<input className={inputCls} name="location" defaultValue={sp.location ?? ""} placeholder="City, county or state" /></label>
        <label className="flex flex-col gap-1">Industry
          <select className={inputCls} name="industry" defaultValue={sp.industry ?? ""}><option value="">All</option>{verticals.map((v) => <option key={v} value={v}>{v.replace(/_/g, " ")}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1">Min fit<input className={inputCls} type="number" min={0} max={100} name="minIcp" defaultValue={sp.minIcp ?? ""} /></label>
        <label className="flex flex-col gap-1">Min intent<input className={inputCls} type="number" min={0} max={100} name="minIntent" defaultValue={sp.minIntent ?? ""} /></label>
        <label className="flex flex-col gap-1">Min contactability<input className={inputCls} type="number" min={0} max={100} name="minContact" defaultValue={sp.minContact ?? ""} /></label>
        <label className="flex flex-col gap-1">Min overall<input className={inputCls} type="number" min={0} max={100} name="minOverall" defaultValue={sp.minOverall ?? ""} /></label>
        <label className="flex flex-col gap-1">Signal within (days)<input className={inputCls} type="number" min={0} name="fresh" defaultValue={sp.fresh ?? ""} /></label>
        <label className="flex flex-col gap-1">Source<input className={inputCls} name="source" defaultValue={sp.source ?? ""} placeholder="e.g. NOAA" /></label>
        <label className="flex flex-col gap-1">Contact status
          <select className={inputCls} name="contact" defaultValue={sp.contact ?? ""}><option value="">Any</option><option value="consent_recorded">Permission recorded</option><option value="no_permission">No permission</option><option value="suppressed">Do not contact</option></select>
        </label>
        <div className="flex items-end gap-3"><button className="rounded-md bg-accent px-3 py-2 text-on-accent" type="submit">Apply</button>{filtered && <a className="py-2 underline" href="?">Clear</a>}</div>
      </form>
      <Card
        title={<span className="flex flex-wrap items-center gap-2">{cls ? CLASS_LABEL[cls] : "Open leads"} <span className="text-sm font-normal text-muted">{result.total} shown</span></span>}
        actions={
          <span className="flex flex-wrap items-center gap-3 text-sm text-muted">
            {oppLimit !== null && <span>{plan.usage["scout.opportunities"]} of {oppLimit} new this month</span>}
            {ready && <ActionButton path="scout.scan" input={{ orgId }} label="Run a scan" redirectToTask={{ orgId }} variant="primary" />}
          </span>
        }
      >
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
            {/* Phones: one card per lead. */}
            <ul className="divide-y divide-line sm:hidden" aria-label="Leads">
              {result.items.map((r) => {
                const o = byId.get(r.id)!;
                const i = r.intelligence;
                const sig = latestSignal(i);
                return (
                  <li key={r.id} className="flex flex-col gap-2 py-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <a className="font-medium underline" href={`/orgs/${orgId}/scout/opportunities/${r.id}`}>{o.prospect.name}</a> {o.demo && <DemoBadge />}
                        <div className="text-sm text-muted">{[o.prospect.city, o.prospect.state].filter(Boolean).join(", ")} · {o.vertical.replace(/_/g, " ")}</div>
                      </div>
                      <div className="flex items-center gap-2"><ClassBadge c={i?.classification ?? "new"} />{i && <PriorityBadge n={i.priority} />}</div>
                    </div>
                    <ScoreChips i={i} />
                    <div className="flex flex-wrap items-center gap-2"><StageBadge stage={o.stage} />{i?.suppression.blocked && <span className="text-sm font-medium text-danger">Do not contact</span>}</div>
                    <p className="text-sm text-muted">{sig ? `${sig.kind.replace(/_/g, " ")} · ${sig.source}` : "No counted signal in the window"}</p>
                    <p className="text-sm"><span className="text-muted">Next: </span>{i ? i.nextAction : "Run a scan to evaluate this lead."}</p>
                  </li>
                );
              })}
            </ul>
            <div className="-mx-4 hidden overflow-x-auto px-4 sm:block">
              <table className="w-full min-w-[48rem] text-base">
                <caption className="sr-only">Leads ranked by classification, then priority, then intent</caption>
                <thead className="text-left text-sm text-muted">
                  <tr>
                    <th scope="col" className="py-3 pr-4 font-normal">Who</th>
                    <th scope="col" className="py-3 pr-4 font-normal">Class · priority</th>
                    <th scope="col" className="py-3 pr-4 font-normal">Scores</th>
                    <th scope="col" className="py-3 pr-4 font-normal">Latest signal</th>
                    <th scope="col" className="py-3 font-normal">Next action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {result.items.map((r) => {
                    const o = byId.get(r.id)!;
                    const i = r.intelligence;
                    const sig = latestSignal(i);
                    return (
                      <tr key={r.id} className="align-top">
                        <td className="py-3 pr-4">
                          <a className="font-medium underline" href={`/orgs/${orgId}/scout/opportunities/${r.id}`}>{o.prospect.name}</a> {o.demo && <DemoBadge />}
                          <div className="text-sm text-muted">{[o.prospect.city, o.prospect.county && `${o.prospect.county} Co.`, o.prospect.state].filter(Boolean).join(", ")}</div>
                          <div className="text-sm text-muted">{o.vertical.replace(/_/g, " ")}</div>
                          <div className="mt-1"><StageBadge stage={o.stage} /></div>
                        </td>
                        <td className="py-3 pr-4">
                          <div className="flex items-center gap-2"><ClassBadge c={i?.classification ?? "new"} />{i && <PriorityBadge n={i.priority} />}</div>
                          {i && <div className="mt-1 text-xs text-muted">Confidence {i.confidence} · coverage {i.dataCoverage}%</div>}
                          {i?.suppression.blocked && <div className="mt-1 text-sm font-medium text-danger">Do not contact</div>}
                        </td>
                        <td className="py-3 pr-4"><ScoreChips i={i} nowrap /></td>
                        <td className="py-3 pr-4 text-sm">{sig ? <>{sig.kind.replace(/_/g, " ")}<div className="text-muted"><When date={sig.at} /> · {sig.source}</div></> : <span className="text-muted">None counted</span>}</td>
                        <td className="max-w-[16rem] py-3 text-sm text-muted">{i ? i.nextAction : <span className="text-muted">Run a scan to evaluate.</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {result.pages > 1 && (
              <nav className="mt-4 flex items-center justify-between text-sm" aria-label="Pagination">
                {result.page <= 1 ? <span className="text-muted">Previous</span> : <a className="underline" href={keep({ page: String(result.page - 1) })}>Previous</a>}
                <span className="text-muted">Page {result.page} of {result.pages}</span>
                {result.page >= result.pages ? <span className="text-muted">Next</span> : <a className="underline" href={keep({ page: String(result.page + 1) })}>Next</a>}
              </nav>
            )}
          </>
        )}
      </Card>
      {!isManager && <p className="mt-3 text-sm text-muted">Managers change setup and record contact permissions.</p>}
    </div>
  );
}
