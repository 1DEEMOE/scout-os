import { getOnboardingState, hasElitePack, listPacks, platformEmailConfigured } from "@wos/core";
import { redirect } from "next/navigation";
import { orgContext } from "@/server/org-context";
import { PageTitle } from "../../../ui";
import { SetupWizard } from "./wizard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Full setup checklist" };

export default async function SetupPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<{ step?: string; advanced?: string }>;
}) {
  const { orgId } = await params;
  const sp = await searchParams;
  const { userId, isManager } = await orgContext(orgId);
  const state = await getOnboardingState({ actorUserId: userId, orgId });
  // One guided setup: unfinished setups go to the short welcome steps. This
  // longer checklist (CSV import, invites) stays available with ?advanced=1.
  if (!state.completedAt && isManager && sp.advanced !== "1" && sp.step !== "checklist") {
    redirect(`/orgs/${orgId}/welcome`);
  }
  if (state.completedAt && sp.step !== "checklist") {
    // Already done — send them to the briefing unless they explicitly reopen.
    redirect(`/orgs/${orgId}/routines/briefing`);
  }
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <PageTitle sub="The longer checklist: import a customer list, invite your team and see what can be connected. The quick setup covers the essentials.">
        Set up Nodwright
      </PageTitle>
      {!isManager ? (
        <p className="text-sm text-muted">Ask an owner or admin to finish setup. You can still browse the checklist on the overview.</p>
      ) : (
        <SetupWizard orgId={orgId} initial={state} emailConfigured={platformEmailConfigured()} packs={listPacks().map((p) => ({ id: p.id, label: p.label, group: p.group, summary: p.summary, elite: hasElitePack(p.id) }))} />
      )}
    </div>
  );
}
