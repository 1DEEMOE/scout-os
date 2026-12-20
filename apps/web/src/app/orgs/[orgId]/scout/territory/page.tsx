import { listFeatureFlags, planSummary } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { PageTitle } from "../../../../ui";
import { ScoutTabs, UpgradeNotice } from "../parts";
import { TerritoryClient } from "./client";

export const metadata = { title: "Service area" };
export const dynamic = "force-dynamic";

export default async function TerritoryPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org, isManager } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  if (!plan.plan.features.includes("scout")) return <UpgradeNotice orgId={orgId} planLabel={plan.plan.label} />;
  const flags = await listFeatureFlags({ actorUserId: userId, orgId });
  const enabled = flags.lead_engine && flags.territory_map;
  return (
    <div>
      <PageTitle sub="Where demand is hottest right now: signal pressure × season × your open leads, by county. Pick cells and turn them into a campaign with a route list and a mailer file.">Territory map</PageTitle>
      <ScoutTabs orgId={orgId} active="territory" role={org.role} />
      {enabled ? (
        <TerritoryClient orgId={orgId} isManager={isManager} />
      ) : (
        <p className="text-sm text-muted">
          Turn on Lead Engine (any industry) and Territory map in <a className="underline" href={`/orgs/${orgId}/settings`}>Settings</a> to use the
          territory map.
        </p>
      )}
    </div>
  );
}
