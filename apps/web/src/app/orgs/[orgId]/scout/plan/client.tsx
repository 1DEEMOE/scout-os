"use client";
import { useState } from "react";
import type { AcquisitionPlan } from "@wos/core";
import { errorMessage, trpc } from "@/lib/trpc";
import { Badge, buttonCls, Card, ErrorText, quietButtonCls } from "../../../../ui";

const STATE_WORD: Record<AcquisitionPlan["state"], string> = { draft: "Waiting for approval", active: "Approved", paused: "Paused", cancelled: "Cancelled", expired: "Expired", superseded: "Replaced by a newer version" };

export function PlanClient({ orgId, role, initial, autonomy }: { orgId: string; role: string; initial: AcquisitionPlan[]; autonomy: { level: number; hostedScheduling: string; liveSending: string } }) {
  const [plans, setPlans] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const manager = role === "owner" || role === "admin";
  const reload = async () => setPlans(await trpc.scout.acquisitionPlans.query({ orgId }));
  const act = async (key: string, fn: () => Promise<unknown>) => { setBusy(key); setErr(null); try { await fn(); await reload(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(null); } };
  const current = plans.find((p) => p.state !== "superseded" && p.state !== "cancelled") ?? null;
  const history = plans.filter((p) => p !== current);
  return (
    <div className="space-y-6">
      <Card>
        <h2 className="text-lg font-semibold">What this can and cannot do today</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-base text-muted">
          <li>Autonomy level {autonomy.level}: Nodwright prepares and searches; a person approves.</li>
          <li>Background monitoring: {autonomy.hostedScheduling}. A plan runs only when you press Run.</li>
          <li>Live sending: {autonomy.liveSending}. Live sources are blocked until separately authorized.</li>
        </ul>
        {role !== "viewer" ? <div className="mt-3"><button className={buttonCls} disabled={busy !== null} onClick={() => void act("draft", () => trpc.scout.acquisitionPlanDraft.mutate({ orgId }))}>{current ? "Draft a new version from my current profile" : "Draft my acquisition plan"}</button></div> : null}
      </Card>
      {err ? <ErrorText message={err} /> : null}
      {current ? <PlanCard p={current} manager={manager} busy={busy} act={act} orgId={orgId} /> : <p className="text-base text-muted">No plan yet. Confirm your services in Find customers, then draft one.</p>}
      {history.length ? (
        <section aria-labelledby="hist"><h2 id="hist" className="mb-2 text-lg font-semibold">Earlier versions</h2>
          <ul className="space-y-1 text-base text-muted">{history.map((p) => <li key={p.id}>Version {p.version}: {STATE_WORD[p.state]}</li>)}</ul></section>
      ) : null}
    </div>
  );
}

function PlanCard({ p, manager, busy, act, orgId }: { p: AcquisitionPlan; manager: boolean; busy: string | null; act: (k: string, f: () => Promise<unknown>) => Promise<void>; orgId: string }) {
  const id = { orgId, acqPlanId: p.id };
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold">Plan version {p.version}</h2><Badge tone={p.state === "active" ? "accent" : "muted"}>{STATE_WORD[p.state]}</Badge></div>
      <p className="mt-1 text-base text-muted">{p.profile.businessName}: {p.profile.services.join(", ")}. Expires {new Date(p.expiresAt).toLocaleDateString()}.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {p.state === "draft" ? <button className={buttonCls} disabled={!manager || busy !== null} onClick={() => void act("approve", () => trpc.scout.acquisitionPlanApprove.mutate(id))}>Approve this plan</button> : null}
        {p.state === "draft" && !manager ? <span className="self-center text-base text-muted">An owner or admin must approve it.</span> : null}
        {p.state === "active" ? <button className={buttonCls} disabled={busy !== null} onClick={() => void act("run", () => trpc.scout.acquisitionPlanRun.mutate(id))}>Run a practice search now</button> : null}
        {p.state === "active" && manager ? <button className={quietButtonCls} disabled={busy !== null} onClick={() => void act("pause", () => trpc.scout.acquisitionPlanPause.mutate(id))}>Pause</button> : null}
        {p.state === "paused" && manager ? <button className={quietButtonCls} disabled={busy !== null} onClick={() => void act("resume", () => trpc.scout.acquisitionPlanResume.mutate(id))}>Resume</button> : null}
        {manager && (p.state === "draft" || p.state === "active" || p.state === "paused") ? <button className={quietButtonCls} disabled={busy !== null} onClick={() => void act("cancel", () => trpc.scout.acquisitionPlanCancel.mutate(id))}>Cancel plan</button> : null}
      </div>
      <details className="mt-4" open><summary className="cursor-pointer text-base font-medium">Strategies</summary>
        <ul className="mt-2 space-y-2 text-base">{p.strategies.map((s) => <li key={s.model}><span className="font-medium">{s.model}</span> <Badge tone={s.status === "practice_ready" ? "accent" : "muted"}>{s.status === "practice_ready" ? "Practice only" : "Blocked"}</Badge><br /><span className="text-muted">Channel: {s.channel}. Needs: {s.prerequisite}</span></li>)}</ul></details>
      <details className="mt-3"><summary className="cursor-pointer text-base font-medium">Sources ({p.sources.length})</summary>
        <ul className="mt-2 space-y-1 text-base text-muted">{p.sources.map((s) => <li key={s.id}><span className="font-medium text-ink">{s.label}</span>: {s.use === "practice_only" ? "practice data only" : "blocked"}. {s.reason}</li>)}</ul></details>
      <details className="mt-3"><summary className="cursor-pointer text-base font-medium">Rules, limits and what needs a person</summary>
        <div className="mt-2 space-y-3 text-base text-muted">
          <div><p className="font-medium text-ink">Schedule</p><p>{p.schedule.note} Last run: {p.schedule.lastRunAt ? new Date(p.schedule.lastRunAt).toLocaleString() : "never"}. Next run: none scheduled.</p></div>
          <div><p className="font-medium text-ink">Research</p><p>{p.research.boundaries.join(". ")}.</p></div>
          <div><p className="font-medium text-ink">Budget</p><p>Up to {p.budget.maxRunsPerWeek} runs a week, {p.budget.maxResultsPerRun} results and {p.budget.maxRequestsPerRun} requests per run.</p></div>
          <div><p className="font-medium text-ink">Needs a person</p><ul className="list-disc pl-5">{p.humanApproval.for.map((x) => <li key={x}>{x}</li>)}</ul></div>
          <div><p className="font-medium text-ink">Stops when</p><ul className="list-disc pl-5">{p.cancelWhen.map((x) => <li key={x}>{x}</li>)}</ul></div>
          <div><p className="font-medium text-ink">Measured by</p><ul className="list-disc pl-5">{p.measurement.map((x) => <li key={x}>{x}</li>)}</ul></div>
        </div></details>
      <section aria-labelledby="runs" className="mt-4"><h3 id="runs" className="text-base font-medium">Run history</h3>
        {p.runs.length === 0 ? <p className="text-base text-muted">No runs yet.</p> : (
          <ul className="mt-1 space-y-1 text-base text-muted">{p.runs.slice(0, 8).map((r) => <li key={r.id}>{new Date(r.at).toLocaleString()}: {r.outcome === "completed" ? `practice run found ${r.found.requesting} request${r.found.requesting === 1 ? "" : "s"}, ${r.found.commercial} commercial, ${r.found.emerging} emerging, ${r.found.potential} potential customers; ${r.firstPartyRequests} confirmed practice request${r.firstPartyRequests === 1 ? "" : "s"}.` : r.note} Nothing was sent.</li>)}</ul>
        )}</section>
    </Card>
  );
}
