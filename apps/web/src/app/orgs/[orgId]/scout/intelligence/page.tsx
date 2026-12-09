import { listEvaluations, SORTS, CLASSES, type Row } from "@wos/core";
import { notFound } from "next/navigation";
import { orgContext } from "@/server/org-context";
import { Card, Empty, inputCls, PageTitle, When } from "../../../../ui";
import { ScoutTabs } from "../parts";
import { ClassBadge, CLASS_LABEL } from "../intelligence-ui";

export const dynamic = "force-dynamic";
const SORT_LABEL: Record<string, string> = { priority: "Priority", overall: "Overall score", fit: "Fit", recent: "Most recently evaluated" };
const ACTION: Record<string, string> = {
  do_not_contact: "Do not contact", review_identity: "Review who this is", resolve_identity: "Confirm who this is", add_information: "Add information", prepare_estimate: "Prepare the estimate",
  confirm_appointment: "Confirm the appointment", respond_to_inquiry: "Reply to their request", monitor_public_opportunity: "Watch this public opportunity", request_information: "Ask for the details you need",
  wait_for_intent: "Wait for a real signal", no_action: "Nothing to do",
};
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function LeadIntelligencePage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { orgId } = await params; const sp = await searchParams;
  const { userId, org } = await orgContext(orgId);
  if (org.role === "viewer") notFound();
  const q = one(sp.q)?.slice(0, 80), classification = (CLASSES as readonly string[]).includes(one(sp.classification) ?? "") ? one(sp.classification) : undefined;
  const sort = (SORTS as readonly string[]).includes(one(sp.sort) ?? "") ? one(sp.sort) : "priority", page = Math.max(1, Math.min(10_000, Number(one(sp.page)) || 1));
  let result: Awaited<ReturnType<typeof listEvaluations>> | null = null, failed = false;
  try { result = await listEvaluations({ actorUserId: userId, orgId, query: { q, classification: classification as never, sort: sort as never, page } }); } catch { failed = true; }
  const link = (over: Record<string, string | number | undefined>) => { const u = new URLSearchParams(); const m = { q, classification, sort, page, ...over }; for (const [k, v] of Object.entries(m)) if (v !== undefined && v !== "" && !(k === "page" && v === 1) && !(k === "sort" && v === "priority")) u.set(k, String(v)); const s = u.toString(); return `/orgs/${orgId}/scout/intelligence${s ? `?${s}` : ""}`; };
  return (
    <div>
      <PageTitle sub="Every customer the engine has evaluated, with the evidence behind each result. Scores are recorded evaluations, not predictions. Nothing here contacts anyone.">Lead intelligence</PageTitle>
      <ScoutTabs orgId={orgId} active="intelligence" role={org.role} />
      <p className="mb-3 text-sm"><a className="underline" href={`/orgs/${orgId}/scout/intelligence/icp`}>Set your ideal customer profile</a></p>
      {failed ? <Empty>We couldn&apos;t load lead intelligence just now. Nothing was changed. Try again in a moment.</Empty>
        : !result || !result.ready ? <Empty>Lead intelligence is not turned on for this workspace yet. Existing Lead Finder features are unchanged.</Empty> : (
        <>
          <form method="get" className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_11rem_13rem_auto]" role="search" aria-label="Filter lead intelligence">
            <label className="flex flex-col gap-1 text-sm">Search by name<input name="q" defaultValue={q ?? ""} maxLength={80} className={inputCls} /></label>
            <label className="flex flex-col gap-1 text-sm">Class
              <select name="classification" defaultValue={classification ?? ""} className={inputCls}><option value="">All</option>{CLASSES.map((c) => <option key={c} value={c}>{CLASS_LABEL[c]}</option>)}</select></label>
            <label className="flex flex-col gap-1 text-sm">Sort by
              <select name="sort" defaultValue={sort} className={inputCls}>{SORTS.map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}</select></label>
            <button className="self-end rounded-md border border-accent px-3 py-2 text-sm text-accent">Apply</button>
          </form>
          {result.items.length === 0 ? <Empty>{q || classification ? "No customers match those filters." : "Nothing has been evaluated yet. Evaluations appear once customer activity has been matched to a customer record."}</Empty> : (
            <Card title={`${result.total} evaluated`}>
              <ul className="divide-y divide-line">
                {result.items.map((r: Row) => (
                  <li key={r.prospectId} className="py-3">
                    <a href={`/orgs/${orgId}/scout/intelligence/${r.prospectId}`} className="flex flex-col gap-2 hover:text-accent sm:flex-row sm:items-center sm:justify-between">
                      <span className="flex flex-wrap items-center gap-2"><span className="font-medium">{r.name}</span><ClassBadge c={r.classification as never} /><span className="text-xs text-muted">Priority {r.priority}/10</span></span>
                      <span className="flex flex-wrap items-center gap-3 text-xs text-muted">
                        <span>Fit {r.icpFit === null ? "unknown" : Math.round(r.icpFit)}</span><span>Intent {Math.round(r.intent)}</span><span>Contactability {Math.round(r.contactability)}</span>
                        <span>Confidence {r.confidence}</span><span>Data {r.dataCoverage}% complete</span><span><When date={r.evaluatedAt} /></span>
                      </span>
                    </a>
                    <p className="mt-1 text-sm text-muted">Next: {ACTION[r.nextAction] ?? "Review"}</p>
                  </li>
                ))}
              </ul>
              <nav aria-label="Pages" className="mt-3 flex items-center justify-between text-sm">
                {result.page > 1 ? <a className="text-accent" href={link({ page: result.page - 1 })}>← Previous</a> : <span />}
                <span className="text-muted">Page {result.page} of {Math.max(1, Math.ceil(result.total / result.pageSize))}</span>
                {result.page * result.pageSize < result.total ? <a className="text-accent" href={link({ page: result.page + 1 })}>Next →</a> : <span />}
              </nav>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
