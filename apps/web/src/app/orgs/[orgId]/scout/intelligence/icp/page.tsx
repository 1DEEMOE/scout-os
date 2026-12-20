import { getIcp } from "@wos/core";
import { notFound } from "next/navigation";
import { orgContext } from "@/server/org-context";
import { Card, Empty, PageTitle } from "../../../../../ui";
import { ScoutTabs } from "../../parts";
import { IcpForm, type IcpValues } from "../../icp-form";

export const dynamic = "force-dynamic";

export default async function IcpPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org, isManager } = await orgContext(orgId);
  if (org.role === "viewer") notFound();
  let r: Awaited<ReturnType<typeof getIcp>> | null;
  try { r = await getIcp({ actorUserId: userId, orgId }); } catch { r = null; }
  const icp = r?.icp ?? null;
  const values: IcpValues = { industries: icp?.industries ?? [], customerCategories: icp?.customerCategories ?? [], propertyTypes: icp?.propertyTypes ?? [], sizeBands: icp?.sizeBands ?? [], valueBands: icp?.valueBands ?? [], services: icp?.services ?? [], states: icp?.geography.states ?? [], excludedIndustries: icp?.exclusions.industries ?? [], excludedCategories: icp?.exclusions.customerCategories ?? [] };
  return (
    <div>
      <PageTitle sub="Describe your ideal customer. The engine compares what it knows about each customer to this. It never invents facts: anything unknown stays unknown.">Ideal customer profile</PageTitle>
      <ScoutTabs orgId={orgId} active="intelligence" role={org.role} />
      {!r ? <Empty>We couldn&apos;t load this just now. Nothing was changed.</Empty>
        : !r.hasProfile ? <Empty>Save your business profile in Setup first, then come back here.</Empty>
        : (
          <Card title="What a good customer looks like">
            {r.invalid && <p className="mb-3 text-sm text-danger">The saved profile could not be read, so it is ignored until you save a new one.</p>}
            <IcpForm orgId={orgId} values={values} status={icp ? icp.status : "none"} canEdit={isManager} />
            <p className="mt-4 text-xs text-muted">Drafting a profile from a plain-English description needs an AI model, which is not connected here.</p>
          </Card>
        )}
      <p className="mt-4 text-sm"><a className="underline" href={`/orgs/${orgId}/scout/intelligence`}>← Back to lead intelligence</a></p>
    </div>
  );
}
