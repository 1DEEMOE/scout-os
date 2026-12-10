import { requireFeature } from "../billing/plans";
import { ANY_ROLE, inOrg, requireRole } from "../org/access";
import { getAutopilot } from "../discovery/autopilot-service";
import { getAcquisitionSetup } from "../discovery/acquisition-onboarding-service";
import { listJobs } from "../jobs/service";
import { listSavedProspects } from "./conversion";
import { getFindView } from "./service";
import { QUOTE_CAPTURE } from "./quote-capture";

/**
 * Acquisition path: one honest, read-only view that connects the confirmed strategy to Autopilot and to the work that follows.
 * It decides nothing and starts nothing. Each stage says what is working, what needs the owner, and what is blocked and why, using the same
 * state the real screens use, so it cannot disagree with them. Human approval stays on every message; live sending is not available.
 */
export type StageState = "ready" | "needs_you" | "blocked" | "not_started";
export interface PathStage { id: string; label: string; state: StageState; detail: string; href: string }
export interface AcquisitionPath { stages: PathStage[]; counts: { savedProspects: number; withNextAction: number; draftsAwaitingApproval: number; completedJobs: number; completedRevenueCents: number }; liveCommunication: "unavailable" }

export async function getAcquisitionPath(input: { actorUserId: string; orgId: string }): Promise<AcquisitionPath> {
  await inOrg(input.orgId, async (tx) => { await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "scout.path.read"); await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.path.read"); });
  const base = `/orgs/${input.orgId}`;
  const [setup, find, auto, saved, jobs] = await Promise.all([
    getAcquisitionSetup(input).catch(() => null), getFindView(input).catch(() => null), getAutopilot(input).catch(() => null), listSavedProspects(input).catch(() => []), listJobs(input).catch(() => []),
  ]);
  const planned = !!setup?.plan && !setup.plan.needsReview && !!find?.hasPlan;
  const withNext = saved.filter((s) => s.nextAction).length;
  const awaiting = auto?.drafts.filter((d) => d.status === "prepared").length ?? 0;
  const done = jobs.filter((j) => j.status === "done");
  const revenue = done.reduce((n, j) => n + (j.estimate?.totalCents ?? 0), 0);
  const live = find?.liveSourcesConnected ?? 0;
  const stages: PathStage[] = [
    { id: "plan", label: "Discovery plan", state: planned ? "ready" : "needs_you", detail: planned ? "Your plan is confirmed." : "Describe your business and confirm the plan.", href: `${base}/scout/start` },
    { id: "services", label: "Services confirmed", state: find?.confirmation && !find.confirmationStale ? "ready" : planned ? "needs_you" : "not_started", detail: find?.confirmation && !find.confirmationStale ? "Search uses the services you confirmed." : "Confirm the services to search for.", href: `${base}/scout/find` },
    { id: "source", label: "Approved source", state: live > 0 ? "ready" : "blocked", detail: live > 0 ? `${live} approved source${live === 1 ? " is" : "s are"} connected.` : "No live source is approved yet. Search shows only clearly labelled practice results until the owner approves one.", href: `${base}/scout/find` },
    { id: "first_party", label: "Your own customer requests", state: "ready", detail: `Practice requests only. Real customer requests are ${QUOTE_CAPTURE.realConsumerCollection}.`, href: `${base}/scout/requests` },
    { id: "monitoring", label: "Opportunity monitoring", state: auto?.discoveryScheduleOn ? "ready" : "not_started", detail: auto?.discoveryScheduleOn ? "A recurring check is on." : "No recurring check is on. Nothing is monitored in the background.", href: `${base}/scout/autopilot` },
    { id: "research", label: "Research preparation", state: auto?.settings.researchAutomation ? (live > 0 ? "ready" : "blocked") : "not_started", detail: !auto?.settings.researchAutomation ? "Research automation is off." : live > 0 ? "Research may prepare notes for businesses you accepted, after the do-not-contact checks pass." : "Turned on, but there is no approved source to research from.", href: `${base}/scout/autopilot` },
    { id: "next_actions", label: "Next actions", state: saved.length === 0 ? "not_started" : withNext === saved.length ? "ready" : "needs_you", detail: saved.length === 0 ? "Save a result to the CRM to start." : `${withNext} of ${saved.length} saved prospect${saved.length === 1 ? " has" : "s have"} a next step.`, href: `${base}/scout/find` },
    { id: "drafts", label: "Message drafts", state: awaiting > 0 ? "needs_you" : auto?.settings.messagePreparation ? "ready" : "not_started", detail: `${awaiting} draft${awaiting === 1 ? "" : "s"} waiting for your approval. Nothing is sent without it, and live sending is not available.`, href: `${base}/scout/autopilot` },
    { id: "outcomes", label: "Outcomes", state: done.length > 0 ? "ready" : "not_started", detail: done.length > 0 ? `${done.length} finished job${done.length === 1 ? "" : "s"} worth $${(revenue / 100).toFixed(2)} (from your estimates).` : "Finished jobs appear here.", href: `${base}/jobs` },
  ];
  return { stages, counts: { savedProspects: saved.length, withNextAction: withNext, draftsAwaitingApproval: awaiting, completedJobs: done.length, completedRevenueCents: revenue }, liveCommunication: "unavailable" };
}
