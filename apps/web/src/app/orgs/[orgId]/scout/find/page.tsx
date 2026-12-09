import { getFindView, planSummary } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { FindClient } from "./client";

export const dynamic = "force-dynamic";

export default async function FindCustomersPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org, isManager } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="Search for customers who are asking for what you sell. Results come only from sources that are really connected. Nothing is sent to anyone.">Find customers looking for my services</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;
  const view = await getFindView({ actorUserId: userId, orgId });
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="find" role={org.role} />
      <FindClient orgId={orgId} isManager={isManager} initial={view} />
    </div>
  );
}
