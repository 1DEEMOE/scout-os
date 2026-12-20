import { listFeatureFlags, planSummary } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { OnboardingClient } from "./client";

export const metadata = { title: "Lead Finder setup" };
export const dynamic = "force-dynamic";

export default async function LeadEngineOnboardingPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org, isManager } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  if (!plan.plan.features.includes("scout")) return <UpgradeNotice orgId={orgId} planLabel={plan.plan.label} />;
  const flags = await listFeatureFlags({ actorUserId: userId, orgId });
  return (
    <div>
      <PageTitle sub="Pick your industry, switch on the signals that fit it, and run your first scan. About five minutes.">Lead Engine setup</PageTitle>
      <ScoutTabs orgId={orgId} active="onboarding" role={org.role} />
      {flags.lead_engine ? (
        <OnboardingClient orgId={orgId} isManager={isManager} />
      ) : (
        <p className="text-sm text-muted">
          Turn on Lead Engine (any industry) in <a className="underline" href={`/orgs/${orgId}/settings`}>Settings</a> first.
        </p>
      )}
    </div>
  );
}
