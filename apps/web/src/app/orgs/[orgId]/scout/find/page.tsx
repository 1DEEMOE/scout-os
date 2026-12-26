import { getAcquisitionPath, getFindView, planSummary } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { PathCard } from "../path-card";
import { FindClient } from "./client";
import { MapsSearch } from "./maps-search";

export const dynamic = "force-dynamic";

export default async function FindCustomersPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org, isManager } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="Search for customers who are asking for what you sell. Results come only from sources that are really connected. Nothing is sent to anyone.">Find customers looking for my services</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;
  const view = await getFindView({ actorUserId: userId, orgId });
  const path = await getAcquisitionPath({ actorUserId: userId, orgId });
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="find" role={org.role} />
      <p className="mb-4 text-base text-muted">Your own customers asking directly? <a className="inline-flex min-h-11 items-center font-medium text-accent underline" href={`/orgs/${orgId}/scout/requests`}>Practice quote requests</a></p>
      <PathCard path={path} orgId={orgId} />
      <FindClient orgId={orgId} isManager={isManager} initial={view} />
      <MapsSearch orgId={orgId} />
    </div>
  );
}
