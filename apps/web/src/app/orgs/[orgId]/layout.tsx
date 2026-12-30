import { headers } from "next/headers";
import { approvalsForReview, batch2Flags, getPauseState, hasElitePack, listAgents, listFeatureFlags, listMyOrgs, listRoutines, listThreads, planSummary, readPackId } from "@wos/core";
import { withTenant } from "@wos/db";
import { getSessionUser } from "@/server/auth";
import { isPlatformAdmin } from "@/server/platform-admin";
import { orgContext } from "@/server/org-context";
import { modelStatus } from "@/server/engine";
import { AI_OFF_MESSAGE, AI_OFF_SHORT } from "@/lib/ai-status";
import { opsCenterEnabled } from "@/ops/flag";
import { OpsShell } from "@/ops/shell";
import type { OpsShellData } from "@/ops/nav";
import { Shell } from "./nav";

export const dynamic = "force-dynamic";

export default async function OrgLayout({ children, params }: { children: React.ReactNode; params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { org, isManager, userId } = await orgContext(orgId);
  const who = { actorUserId: userId, orgId };
  const [pause, plan, agents, routines, threads, approvals, orgs, user, wsFlags] = await Promise.all([
    getPauseState(who),
    planSummary(who),
    listAgents(who),
    listRoutines(who),
    listThreads(who),
    approvalsForReview(who),
    listMyOrgs({ actorUserId: userId }),
    getSessionUser(await headers()),
    listFeatureFlags(who),
  ]);
  const model = modelStatus();
  const packId = await withTenant(orgId, (tx) => readPackId(tx));
  const banners = (
    <div className="mb-4 flex flex-col gap-3 empty:hidden sm:mb-8">
      {pause.paused && (
        <div role="alert" className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-danger/40 bg-danger/5 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <span>
            <strong>Agents are paused.</strong> No agent takes any action and Nodwright hands nothing off. Paused by {pause.pausedByName}.
          </span>
          <a className="font-medium underline" href={`/orgs/${orgId}/settings#agents`}>Open Settings</a>
        </div>
      )}
      {model !== "live" && (
        <div role="status" className="rounded-[var(--radius-card)] border border-warn/40 bg-warn/5 px-4 py-2.5 text-small sm:px-5 sm:py-4 sm:text-base">
          {model === "mock" ? (
            <>
              <span className="sm:hidden">Demo mode: no live AI model is connected.</span>
              <span className="hidden sm:inline">Demo mode: no live AI model is connected. Agents use a scripted MOCK model and propose no real actions.</span>
            </>
          ) : (
            <>
              <span className="sm:hidden">{AI_OFF_SHORT}</span>
              <span className="hidden sm:inline">{AI_OFF_MESSAGE}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
  const shellData = {
    orgId,
    orgName: org.name,
    role: org.role,
    isManager,
    isViewer: org.role === "viewer",
    hasScout: plan.plan.features.includes("scout"),
    hasEliteJobs: hasElitePack(packId ?? ""),
    waiting: approvals.open.length,
    teammates: agents.map((a) => ({ id: a.id, name: a.displayName, active: a.status === "active" })),
    routines: routines.slice(0, 6).map((r) => ({ id: r.id, name: r.name, kind: r.kind })),
    threads: threads.slice(0, 5).map((t) => ({ id: t.id, title: t.title })),
    orgs: orgs.map((o) => ({ orgId: o.orgId, name: o.name, role: o.role })),
    user: { name: user?.name ?? "", email: user?.email ?? "" },
    isPlatformAdmin: isPlatformAdmin(user),
    flags: {
      ...batch2Flags(),
      sequences: wsFlags.sequences,
      commerce: wsFlags.commerce,
      chatWidget: wsFlags.chat_widget,
      benchmarks: wsFlags.benchmarks,
    },
  };
  if (opsCenterEnabled()) {
    const opsData: OpsShellData = {
      orgId,
      orgName: org.name,
      role: org.role,
      isManager,
      isViewer: org.role === "viewer",
      waiting: approvals.open.length,
      orgs: shellData.orgs,
      user: shellData.user,
      isPlatformAdmin: shellData.isPlatformAdmin,
      live: true,
    };
    return (
      <OpsShell banners={banners} data={opsData}>
        {children}
      </OpsShell>
    );
  }
  return (
    <Shell banners={banners} data={shellData}>
      {children}
    </Shell>
  );
}
