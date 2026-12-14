import { getBusinessProfile, getOnboardingState, listIntegrations, listPacks } from "@wos/core";
import { redirect } from "next/navigation";
import { orgContext } from "@/server/org-context";
import { POPULAR_PACKS, stepFromOnboarding } from "./progress";
import { emailStepAvailable } from "./email-step";
import { Welcome } from "./welcome";

export const dynamic = "force-dynamic";
export const metadata = { title: "Welcome" };

/**
 * The one guided setup, for self-serve sign-ups and invited clients alike:
 * two or three short steps with smart defaults, ending on Today with a first
 * briefing. The email step is shown only when this server can connect email.
 */
export default async function WelcomePage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<{ step?: string; zip?: string }> }) {
  const { orgId } = await params;
  const sp = await searchParams;
  const { userId, isManager } = await orgContext(orgId);
  if (!isManager) redirect(`/orgs/${orgId}`);
  const who = { actorUserId: userId, orgId };
  const [state, integrations, profile] = await Promise.all([getOnboardingState(who), listIntegrations(who), getBusinessProfile(who).catch(() => null)]);
  const counties = (profile?.serviceArea as { counties?: { county: string; state: string }[] } | undefined)?.counties ?? [];
  const serviceArea = counties.length ? counties.map((c) => `${c.county} County, ${c.state}`).join(" and ") : null;
  if (state.completedAt) redirect(`/orgs/${orgId}`);
  const emailConnected = integrations.some((i) => i.provider === "google" && i.status === "active");
  const emailConnectAvailable = emailStepAvailable();
  const emailStep = emailConnectAvailable || emailConnected;
  const asked = Number(sp.step);
  let step: 1 | 2 | 3 = asked === 1 || asked === 2 || asked === 3 ? asked : stepFromOnboarding(state.step);
  if (step === 2 && !emailStep) step = 3;
  // No trade yet means a self-serve sign-up (an operator-made workspace already has one).
  const selfServe = !state.industry;
  return (
    <Welcome
      orgId={orgId}
      step={step}
      name={state.orgName}
      industry={state.industry ?? ""}
      selfServe={selfServe}
      emailStep={emailStep}
      popular={[...POPULAR_PACKS]}
      packs={listPacks().map((p) => ({ id: p.id, label: p.label, group: p.group, summary: p.summary, watchLine: p.watchLine, weather: p.signals.includes("weather") }))}
      zip={(sp.zip ?? "").replace(/\D/g, "").slice(0, 5)}
      serviceArea={serviceArea}
      hasDemoData={state.hasDemoData}
      leadFinder={state.industry && state.leadFinder.status !== "ready" && state.leadFinder.status !== "no_industry" ? state.leadFinder.message : null}
      emailConnectAvailable={emailConnectAvailable}
      emailConnected={emailConnected}
    />
  );
}
