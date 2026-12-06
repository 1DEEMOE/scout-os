import { evaluationDetail } from "@wos/core";
import { notFound } from "next/navigation";
import { orgContext } from "@/server/org-context";
import { Badge, Card, Empty, PageTitle, When } from "../../../../../ui";
import { ScoutTabs } from "../../parts";
import { ClassBadge } from "../../intelligence-ui";

export const dynamic = "force-dynamic";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXPLAIN: [string, string][] = [["discovered", "How we found them"], ["matches", "Why they fit"], ["intentEvidence", "What they did"], ["recency", "How recent"], ["unknowns", "What we don't know"], ["classification", "Why this class"], ["priority", "Priority"], ["action", "Next step"], ["authorized", "What is allowed"]];
type Ev = { id?: string; kind?: string; occurredAt?: string; points?: number; reason?: string | null; provenance?: string; verification?: string; status?: string };

export default async function LeadIntelligenceDetail({ params }: { params: Promise<{ orgId: string; prospectId: string }> }) {
  const { orgId, prospectId } = await params;
  if (!ID.test(prospectId)) notFound();
  const { userId, org } = await orgContext(orgId);
  if (org.role === "viewer") notFound();
  let d: Awaited<ReturnType<typeof evaluationDetail>> | null = null;
  try { d = await evaluationDetail({ actorUserId: userId, orgId, prospectId }); } catch { return <div><PageTitle>Lead intelligence</PageTitle><ScoutTabs orgId={orgId} active="intelligence" role={org.role} /><Empty>We couldn&apos;t load this lead just now. Nothing was changed.</Empty></div>; }
  if (!d.ready) return <div><PageTitle>Lead intelligence</PageTitle><ScoutTabs orgId={orgId} active="intelligence" role={org.role} /><Empty>Lead intelligence is not turned on for this workspace yet.</Empty></div>;
  if (!d.found) notFound();
  const e = d.evaluation, inc = e.includedEvidence as Ev[], exc = e.excludedEvidence as Ev[];
  const blocked = Object.values(d.current.suppression).includes("suppressed");
  return (
    <div>
      <PageTitle sub="The recorded evaluation, the evidence behind it, and what is allowed now.">{d.name}</PageTitle>
      <ScoutTabs orgId={orgId} active="intelligence" role={org.role} />
      <p className="mb-3 text-sm"><a className="text-accent" href={`/orgs/${orgId}/scout/intelligence`}>← All lead intelligence</a></p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Right now">
          <div className="flex flex-wrap items-center gap-2"><ClassBadge c={d.current.classification as never} />{blocked && <Badge tone="danger">Do not contact</Badge>}</div>
          <p className="mt-2 text-sm">{d.current.nextAction.text}</p>
          <p className="mt-1 text-xs text-muted">{d.current.nextAction.why}</p>
          {d.current.changedSinceStored && <p className="mt-2 text-xs text-warn">This differs from the stored evaluation because contact rules changed since it was recorded. The stored result below is kept as history.</p>}
          <p className="mt-2 text-xs text-muted">Checked <When date={d.current.recomputedAt} />. This view never sends anything.</p>
        </Card>
        <Card title={`Recorded evaluation #${e.seq}`}>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Fit</dt><dd>{e.icpFit === null ? "Unknown" : Math.round(e.icpFit)}</dd><dt className="text-muted">Intent</dt><dd>{Math.round(e.intent)}</dd>
            <dt className="text-muted">Contactability</dt><dd>{Math.round(e.contactability)}</dd><dt className="text-muted">Overall</dt><dd>{Math.round(e.overall)}</dd>
            <dt className="text-muted">Priority</dt><dd>{e.priority}/10</dd><dt className="text-muted">Evidence confidence</dt><dd>{e.confidence}</dd>
            <dt className="text-muted">Data completeness</dt><dd>{e.dataCoverage}%</dd><dt className="text-muted">Who this is</dt><dd>{e.identity.replaceAll("_", " ")}</dd>
          </dl>
          <p className="mt-2 text-xs text-muted">Evaluated <When date={e.evaluatedAt} /> · model {e.modelVersion} · settings {e.configVersion} · fingerprint {e.fingerprint.slice(0, 12)}</p>
        </Card>
      </div>
      <div className="mt-4"><Card title="Why">
        <dl className="flex flex-col gap-2 text-sm">{EXPLAIN.filter(([k]) => e.explanation[k]).map(([k, label]) => <div key={k}><dt className="text-xs uppercase tracking-wide text-muted">{label}</dt><dd>{String(e.explanation[k])}</dd></div>)}</dl>
      </Card></div>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title={`Evidence used (${inc.length})`}>
          {inc.length === 0 ? <Empty>No activity counted toward this result.</Empty> : <ol className="divide-y divide-line text-sm">{inc.map((x, i) => <li key={x.id ?? i} className="py-2"><span className="font-medium">{(x.kind ?? "").replaceAll("_", " ")}</span>{typeof x.points === "number" && <span className="ml-2 text-xs text-muted">+{x.points} intent</span>}<p className="text-xs text-muted">{x.reason ?? ""}</p></li>)}</ol>}
        </Card>
        <Card title={`Seen but not counted (${exc.length})`}>
          {exc.length === 0 ? <Empty>Nothing was set aside.</Empty> : <ol className="divide-y divide-line text-sm">{exc.map((x, i) => <li key={x.id ?? i} className="py-2"><p className="text-xs text-muted">{x.reason ?? "Not counted"}</p></li>)}</ol>}
        </Card>
      </div>
      <div className="mt-4"><Card title="History">
        <ol className="divide-y divide-line text-sm">{d.history.map((h) => <li key={h.seq} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>#{h.seq} · <ClassBadge c={h.classification as never} /> · priority {h.priority}</span><span className="text-xs text-muted"><When date={h.evaluatedAt} /> · {h.fingerprint.slice(0, 10)}</span></li>)}</ol>
        <p className="mt-2 text-xs text-muted">History is append-only. Earlier results are never edited.</p>
      </Card></div>
    </div>
  );
}
