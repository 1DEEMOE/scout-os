import { listQuoteRequestsForOrg, planSummary, QUOTE_CAPTURE } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { RequestsClient } from "./client";

export const dynamic = "force-dynamic";

export default async function QuoteRequestsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="Practice quote requests for your own team to rehearse the full path from a customer asking to a finished job. Real customer requests are switched off.">Quote requests</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;
  const requests = org.role === "viewer" ? [] : await listQuoteRequestsForOrg({ actorUserId: userId, orgId });
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="find" role={org.role} />
      <RequestsClient orgId={orgId} canEdit={org.role !== "viewer"} initial={requests} realCollection={QUOTE_CAPTURE.realConsumerCollection} />
    </div>
  );
}
