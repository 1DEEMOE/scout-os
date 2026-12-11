import { listIdentityReviewCases } from "@wos/core";
import { notFound } from "next/navigation";
import { orgContext } from "@/server/org-context";
import { ActionForm } from "../../../../actions";
import { Badge, Card, Empty, inputCls, PageTitle, When } from "../../../../ui";
import { ScoutTabs } from "../parts";

export const dynamic = "force-dynamic";

const BASIS: Record<string, string> = { candidate: "Possible match", verified: "Previously confirmed" };
const REL: Record<string, string> = { current: "", ended: "Number was reassigned or removed", not_yet: "Linked after this message" };
const REASON: Record<string, string> = { multiple_subjects: "More than one customer uses this number or email", conflicting_verified: "Two customers are both confirmed for this contact", needs_review: "Needs a person to look", deferred_by_staff: "Set aside earlier" };

export default async function IdentityReviewPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, isManager, org } = await orgContext(orgId);
  if (org.role === "viewer") notFound();
  const list = await listIdentityReviewCases({ actorUserId: userId, orgId });
  return (
    <div>
      <PageTitle sub="Who is this message from? Only people on your owners and admins list can decide. Deciding links the message to a customer record. It never gives or restores permission to contact anyone.">Identity review</PageTitle>
      <ScoutTabs orgId={orgId} active="identity" role={org.role} />
      {!list.ready ? (
        <Empty>Identity review is not turned on for this workspace yet.</Empty>
      ) : list.cases.length === 0 ? (
        <Empty>Nothing to review. Messages that match exactly one confirmed customer are linked on their own.</Empty>
      ) : (
        <ul className="flex flex-col gap-4">
          {list.cases.map((c) => (
            <li key={c.id}>
              <Card title={`${c.event.kind.replaceAll("_", " ")} · ${c.event.channel ?? "no contact"}`}>
                <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
                  <Badge>{REASON[c.reason] ?? "Needs review"}</Badge>
                  <span>{c.event.providerVerified ? "Message verified by the provider" : "Form entry, not verified"}</span>
                  <When date={c.event.occurredAt} />
                </div>
                <ul className="mt-3 divide-y divide-line text-sm">
                  {c.candidates.map((p) => (
                    <li key={p.prospectId} className="flex flex-col gap-2 py-3">
                      <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{p.name}</span><Badge>{BASIS[p.basis]}</Badge>{REL[p.relationship] && <span className="text-xs text-muted">{REL[p.relationship]}</span>}</div>
                      {isManager && (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <ActionForm path="scout.decideIdentity" fixed={{ orgId, caseId: c.id, decision: "confirm", prospectId: p.prospectId }} submitLabel="This is them">
                            <input name="reason" required minLength={5} maxLength={500} placeholder="Why (no phone numbers or emails)" className={inputCls} />
                          </ActionForm>
                          <ActionForm path="scout.decideIdentity" fixed={{ orgId, caseId: c.id, decision: "reject", prospectId: p.prospectId }} submitLabel="Not them" quiet>
                            <input name="reason" required minLength={5} maxLength={500} placeholder="Why (no phone numbers or emails)" className={inputCls} />
                          </ActionForm>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {isManager ? (
                  <div className="mt-2">
                    <ActionForm path="scout.decideIdentity" fixed={{ orgId, caseId: c.id, decision: "leave_unresolved" }} submitLabel="Not sure yet" quiet>
                      <input name="reason" required minLength={5} maxLength={500} placeholder="Why (no phone numbers or emails)" className={inputCls} />
                    </ActionForm>
                  </div>
                ) : <p className="mt-2 text-xs text-muted">Owners and admins decide.</p>}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
