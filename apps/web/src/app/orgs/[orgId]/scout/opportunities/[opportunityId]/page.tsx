import { notFound } from "next/navigation";
import { AppError, getBusinessProfile, getOpportunity, listMembers, planSummary, type StoredIntelligence } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton, ActionForm } from "../../../../../actions";
import { Badge, Card, inputCls, PageTitle, StateBadge, When } from "../../../../../ui";
import { actorName, DemoBadge, ScoreTable, ScoutTabs, StageBadge, UpgradeNotice, Utc } from "../../parts";
import { QualifyForm } from "../../forms";
import { CLASS_WHY, ClassBadge, IntelligenceBreakdown, latestSignal } from "../../intelligence-ui";
import { BasisTag, ContactAuthorization, FindingList, NextAction } from "../../record-parts";
import { vocabFor } from "../../vocab";

export const dynamic = "force-dynamic";

type Explanation = {
  whyIdentified: string;
  whyRelevant: string;
  evidence: { signalId: string; description: string; place: string; distanceMiles: number | null; eventAt: string; source: string; confidence: string; demo?: boolean }[];
  missingInformation: string[];
  recommendedAction: string;
  confidenceBasis: string;
};

const BASIS_LABEL: Record<string, string> = { existing_customer: "existing customer", inbound_inquiry: "they contacted you", express_written_consent: "written consent" };
const AVAILABLE: Record<string, string> = {
  prospect: "Yes. If they have been in touch you can mark the lead engaged, or you can rule it out.",
  engaged: "Yes. Answer a few qualification questions below.",
  qualified: "Yes. You can hand it to Pipeline below.",
  opportunity: "Already in Pipeline. Continue the work there.",
  disqualified: "No. A person ruled this lead out.",
};

export default async function OpportunityPage({ params }: { params: Promise<{ orgId: string; opportunityId: string }> }) {
  const { orgId, opportunityId } = await params;
  const { userId, isManager, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  if (!plan.plan.features.includes("scout")) return <UpgradeNotice orgId={orgId} planLabel={plan.plan.label} />;
  const d = await getOpportunity({ actorUserId: userId, orgId, opportunityId }).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const { opportunity: o, prospect: p } = d;
  const [members, profile] = await Promise.all([listMembers({ actorUserId: userId, orgId }), getBusinessProfile({ actorUserId: userId, orgId })]);
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const e = o.explanation as unknown as Explanation;
  const i = (e as unknown as { intelligence?: StoredIntelligence }).intelligence ?? null;
  const cls = i?.classification ?? "new";
  const open = o.stage !== "disqualified";
  const handoffRunning = d.handoff && !["COMPLETED", "FAILED"].includes(d.handoff.state);
  const v = vocabFor(profile?.services, profile?.idealCustomer, o.vertical);
  const industry = o.vertical.replace(/_/g, " ");
  const place = [p.city, p.county && `${p.county} Co.`, p.state].filter(Boolean).join(", ");
  const sig = latestSignal(i);
  const found = [p.email && { type: "email", value: p.email }, p.phone && { type: "phone", value: p.phone }, [p.address, p.city, p.state, p.postalCode].filter(Boolean).length > 1 && { type: "address", value: [p.address, p.city, p.state, p.postalCode].filter(Boolean).join(", ") }].filter(Boolean) as { type: string; value: string }[];
  const restrictions = [
    "Nodwright never contacts anyone on its own.",
    d.suppressed ? "This contact is marked do not contact." : !d.permission ? "No permission to contact is on file, so outreach would need a permission you record first." : "",
  ].filter(Boolean);

  return (
    <div>
      <PageTitle sub={<a className="underline" href={`/orgs/${orgId}/scout/leads`}>Back to leads</a>}>
        <span className="flex flex-wrap items-center gap-2">{p.name} <StageBadge stage={o.stage} /> {o.demo && <DemoBadge />}</span>
      </PageTitle>
      <ScoutTabs orgId={orgId} active="feed" role={org.role} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card title="Opportunity summary">
            <div className="flex flex-wrap items-center gap-2"><ClassBadge c={cls} />{i && <span className="text-sm text-muted">Priority {i.priority}/10</span>}</div>
            <p className="mt-2 text-base">{CLASS_WHY[cls]}</p>
            <p className="mt-2 text-base text-muted">{v.relevanceNote(industry)}</p>
          </Card>

          <Card title="Next best action">
            <NextAction
              label={i ? i.nextAction : e.recommendedAction}
              why={CLASS_WHY[cls]}
              evidence={sig ? `${sig.kind.replace(/_/g, " ")} from ${sig.source}` : "No counted signal yet, so the suggestion rests on the match to your profile only."}
              availability={AVAILABLE[o.stage] ?? "See the actions below."}
              approval={o.stage === "qualified" ? "Handing to Pipeline creates tasks, and each change to your customer records waits for your approval." : "Recording what you know does not need approval. Nothing is sent to the business."}
              restrictions={restrictions}
            />
          </Card>

          {open && o.stage === "prospect" && (
            <Card title="They got in touch?">
              <ActionForm path="scout.engage" fixed={{ orgId, opportunityId: o.id }} submitLabel="Mark engaged">
                <label className="flex flex-col gap-1 text-base">What happened
                  <textarea name="evidence" required minLength={5} rows={2} placeholder="Called the office on Tuesday asking for an inspection." className={inputCls} />
                </label>
              </ActionForm>
              <p className="mt-2 text-sm text-muted">An email from them is picked up automatically when the inbox syncs.</p>
            </Card>
          )}
          {o.stage === "engaged" && <Card title="Qualify"><QualifyForm orgId={orgId} opportunityId={o.id} questions={d.qualificationQuestions} /></Card>}
          {o.stage === "qualified" && (
            <Card title="Hand to Pipeline">
              {handoffRunning ? (
                <p className="text-base">Handoff in progress: <a className="underline" href={`/orgs/${orgId}/tasks/${d.handoff!.id}`}>task</a> <StateBadge state={d.handoff!.state} /></p>
              ) : (
                <>
                  <p className="mb-3 text-base text-muted">Pipeline saves the contact, opens a deal and adds a note. Each change to your customer records waits for approval.</p>
                  <ActionButton path="scout.handoff" input={{ orgId, opportunityId: o.id }} label="Hand to Pipeline" variant="primary" redirectToTask={{ orgId }} />
                </>
              )}
            </Card>
          )}
          {open && (
            <Card title="Rule out">
              <ActionForm path="scout.disqualify" fixed={{ orgId, opportunityId: o.id }} submitLabel="Rule out" quiet>
                <label className="flex flex-col gap-1 text-base">Reason
                  <input name="reason" required minLength={3} maxLength={500} placeholder="Renter, not the owner" className={inputCls} />
                </label>
              </ActionForm>
            </Card>
          )}

          <Card title="What Nodwright knows">
            <h3 className="text-base font-semibold">On record</h3>
            <div className="mt-2">
              <FindingList label="Recorded evidence" items={e.evidence.map((ev) => ({
                claim: `${ev.description} (${ev.distanceMiles === null ? "same county" : `${ev.distanceMiles} mi away`}, ${ev.place})`,
                basis: "observed" as const,
                sourceName: `Source: ${ev.source}`,
                date: new Date(ev.eventAt).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }),
                limit: "Preliminary and not quality-controlled. A public storm report is not evidence of damage to this property.",
              }))} />
              {e.evidence.some((x) => x.demo) && <p className="mt-2"><DemoBadge /></p>}
            </div>
            <h3 className="mt-5 text-base font-semibold">Our reading</h3>
            <dl className="mt-2 flex flex-col gap-3 text-base">
              <div><dt className="text-muted">Why identified</dt><dd>{e.whyIdentified}</dd></div>
              <div><dt className="text-muted">Why it may be relevant</dt><dd>{e.whyRelevant}</dd></div>
              <div><dt className="text-muted">Recommended next step</dt><dd className="font-medium">{e.recommendedAction}</dd></div>
              <div><dt className="text-muted">How sure</dt><dd>{e.confidenceBasis}</dd></div>
            </dl>
            <h3 className="mt-5 text-base font-semibold">Not known</h3>
            <dl className="mt-2"><dt className="text-muted">What&apos;s missing</dt>
              <dd><ul className="mt-1 grid gap-1">{e.missingInformation.map((m) => <li key={m} className="flex gap-2"><BasisTag basis="unknown" label="" /><span>{m}</span></li>)}</ul></dd></dl>
          </Card>

          <Card title="Activity history">
            <ol className="flex flex-col gap-2 text-base">
              {d.events.map((ev) => (
                <li key={ev.id} className="border-l-2 border-line pl-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {ev.fromStage ? <><StageBadge stage={ev.fromStage} /> → </> : null}<StageBadge stage={ev.toStage} />
                    <span className="text-sm text-muted"><When date={ev.createdAt} /> · {actorName(names, ev.actorType, ev.actorId)}</span>
                  </div>
                  <p className="text-muted">{ev.evidence}</p>
                </li>
              ))}
            </ol>
            {d.outreach.length > 0 && (
              <>
                <h3 className="mt-4 mb-2 text-base font-medium">Emails</h3>
                <ul className="text-base">
                  {d.outreach.map((x) => (
                    <li key={x.id} className="flex flex-wrap items-center gap-2 py-1">
                      <Badge tone={x.kind === "sent" ? "accent" : "danger"}>{x.kind}</Badge> {x.recipient}
                      {x.reason && <span className="text-muted">({x.reason === "suppressed" ? "do-not-contact" : "no permission"})</span>}
                      <span className="text-sm text-muted"><When date={x.createdAt} /></span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>

          <details className="rounded-[var(--radius-card)] border border-line bg-surface">
            <summary className="flex min-h-11 cursor-pointer items-center px-5 text-base font-medium">Evidence and advanced intelligence</summary>
            <div className="flex flex-col gap-4 border-t border-hairline p-5">
              {i ? (
                <section aria-labelledby="adv-intel"><h3 id="adv-intel" className="mb-2 text-base font-semibold">Intelligence</h3><IntelligenceBreakdown i={i} /></section>
              ) : (
                <section aria-labelledby="adv-intel"><h3 id="adv-intel" className="mb-2 text-base font-semibold">Intelligence</h3><p className="text-base text-muted">Not yet evaluated. Run a scan and this lead gets separate fit, intent and contactability scores with their evidence.</p></section>
              )}
              <section aria-labelledby="adv-match">
                <h3 id="adv-match" className="mb-1 text-base font-semibold">How this match was found</h3>
                <p className="mb-2 text-sm text-muted">This older storm-proximity score only decides whether a lead is created. The fit, intent and contactability scores decide how it is classified.</p>
                <ScoreTable score={o.score} breakdown={o.scoreBreakdown as Record<string, unknown>} />
              </section>
              <section aria-labelledby="adv-ev"><h3 id="adv-ev" className="mb-1 text-base font-semibold">Source records ({e.evidence.length})</h3>
                <ul className="divide-y divide-line text-base">{e.evidence.map((ev) => <li key={ev.signalId} className="py-2"><span className="font-medium">{ev.description}</span> <span className="text-muted">· {ev.place} · <Utc date={ev.eventAt} /> · {ev.source}, confidence {ev.confidence}</span></li>)}</ul>
              </section>
            </div>
          </details>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Card title="Business identity">
            <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-y-2 text-base">
              <dt className="text-muted">Business</dt><dd className="break-words font-medium">{p.name}</dd>
              <dt className="text-muted">Type</dt><dd className="capitalize">{industry}</dd>
              <dt className="text-muted">Where</dt><dd>{place || "Not known"}</dd>
              <dt className="text-muted">Stage</dt><dd><StageBadge stage={o.stage} /></dd>
            </dl>
          </Card>
          <Card title="Contact options">
            <ContactAuthorization c={{ found, permission: d.suppressed ? "suppressed" : d.permission ? "recorded" : "none", permissionBasis: d.permission ? BASIS_LABEL[d.permission.basis] : undefined }} />
            {!d.suppressed && p.email && (
              <div className="mt-3">
                <ActionButton path="scout.suppress" input={{ orgId, email: p.email, reason: "opt_out" }} label="Add to do-not-contact" variant="danger" confirm={`Never email ${p.email} from Nodwright?`} />
              </div>
            )}
            {!isManager && <p className="mt-3 text-sm text-muted">Recording contact permissions is for managers.</p>}
          </Card>
        </div>
      </div>
    </div>
  );
}
