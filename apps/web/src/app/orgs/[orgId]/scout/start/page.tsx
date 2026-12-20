import { getAcquisitionSetup, planSummary } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { StartClient } from "./client";

export const dynamic = "force-dynamic";

export default async function AcquisitionSetupPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org, isManager } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="Tell Nodwright about your business in your own words. It builds a plan you can read, correct and confirm. About five minutes. Nothing is sent to anyone.">Set up your acquisition plan</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;
  const setup = await getAcquisitionSetup({ actorUserId: userId, orgId });
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="start" role={org.role} />
      <StartClient orgId={orgId} isManager={isManager} initial={setup} />
    </div>
  );
}
