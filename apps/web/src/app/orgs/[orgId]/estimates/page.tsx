import { listEstimates, listFeatureFlags } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Badge, Card, Empty, PageTitle, money } from "../../../ui";
import { EstimateActions, NewEstimate } from "./estimates-client";

export const dynamic = "force-dynamic";

/**
 * Estimates — the money loop's surface. Create → (approval-gated) text the
 * link → the customer accepts on the public /e/ page → the owner marks it
 * paid. Nothing is auto-charged; sends sit in Approvals first.
 */
export default async function EstimatesPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, isManager } = await orgContext(orgId);
  const flags = await listFeatureFlags({ actorUserId: userId, orgId });
  if (!flags.commerce) {
    return (
      <div className="flex flex-col gap-6">
        <PageTitle sub="Quotes your customers can accept from a text link.">Estimates</PageTitle>
        <Card title="Estimates are off">
          <p className="text-sm text-muted">An owner or admin can turn on Estimates and payments from Settings → Features.</p>
        </Card>
      </div>
    );
  }
  const estimates = await listEstimates({ actorUserId: userId, orgId });

  return (
    <div className="flex flex-col gap-6">
      <PageTitle sub="Build a quote, text the link (after your OK), the customer accepts or declines — and you mark it paid when the money lands.">Estimates</PageTitle>

      {isManager && (
        <Card title="New estimate">
          <NewEstimate orgId={orgId} />
        </Card>
      )}

      <Card title={<span className="flex items-center gap-2">All estimates {estimates.length > 0 && <Badge>{estimates.length}</Badge>}</span>}>
        {estimates.length === 0 ? (
          <Empty>No estimates yet. The first one takes about a minute.</Empty>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {estimates.map((e) => (
              <li key={e.id} className="flex flex-col gap-2 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong>{e.number}</strong> — {e.customerName}{" "}
                    <Badge tone={e.status === "paid" || e.status === "accepted" ? "accent" : e.status === "declined" || e.status === "cancelled" ? "danger" : "muted"}>{e.status}</Badge>
                  </span>
                  <span className="font-semibold">{money(e.totalCents, e.currency)}</span>
                </div>
                <div className="text-muted">
                  {e.items.length} item{e.items.length === 1 ? "" : "s"}
                  {e.phone ? ` · ${e.phone}` : " · no phone — share the link yourself"}
                </div>
                {isManager && <EstimateActions orgId={orgId} estimateId={e.id} status={e.status} hasPhone={!!e.phone} />}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
