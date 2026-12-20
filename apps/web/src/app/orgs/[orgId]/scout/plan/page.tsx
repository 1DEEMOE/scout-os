import { getAcquisitionPlans, planSummary, PLAN_AUTONOMY } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { PlanClient } from "./client";

export const dynamic = "force-dynamic";

export default async function AcquisitionPlanPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  const title = <PageTitle sub="What Nodwright intends to do to find you customers, in plain words. Nothing runs until an owner or admin approves it, and nothing is ever sent to anyone from here.">Acquisition plan</PageTitle>;
  if (!plan.plan.features.includes("scout")) return <div>{title}<UpgradeNotice orgId={orgId} planLabel={plan.plan.label} /></div>;
  const plans = org.role === "viewer" ? [] : await getAcquisitionPlans({ actorUserId: userId, orgId });
  return (
    <div>
      {title}
      <ScoutTabs orgId={orgId} active="find" role={org.role} />
      <PlanClient orgId={orgId} role={org.role} initial={plans} autonomy={PLAN_AUTONOMY} />
    </div>
  );
}
