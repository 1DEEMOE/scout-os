"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls } from "../../../../ui";

type S = { enabled: boolean; frequency: "daily" | "weekly" | "monthly"; paused: boolean; pauseReason: string | null; researchRefresh: boolean; researchRefreshDays: number; notifyDailySummary: boolean; notifyChannel: "in_app" | "email" };

/** Discovery frequency, research refresh, summary notifications, pause and resume. Saving changes settings only; nothing here runs a scan or contacts anyone. */
export function ScheduleForm({ orgId, s, canControl }: { orgId: string; s: S; canControl: boolean }) {
  const router = useRouter(); const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [saved, setSaved] = useState(false);
  const run = async (fn: () => Promise<unknown>) => { setError(null); setSaved(false); setBusy(true); try { await fn(); setSaved(true); router.refresh(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); } };
  return (
    <div className="grid gap-4">
      <form className="grid gap-3 sm:max-w-lg" onSubmit={(e) => {
        e.preventDefault(); const f = new FormData(e.currentTarget);
        void run(() => trpc.scout.updateContinuous.mutate({ orgId, patch: { enabled: f.get("enabled") === "on", frequency: String(f.get("frequency")), researchRefresh: f.get("refresh") === "on", researchRefreshDays: Number(f.get("days")), notifyDailySummary: f.get("notify") === "on", notifyChannel: String(f.get("channel")) } }));
      }}>
        <fieldset disabled={!canControl || busy} className="grid gap-3">
          <legend className="sr-only">Scheduled discovery settings</legend>
          <label className="flex min-h-11 items-center gap-3 text-base"><input type="checkbox" name="enabled" defaultChecked={s.enabled} className="size-6 shrink-0" />Keep looking for new businesses on a schedule</label>
          <label htmlFor="ap-freq" className="flex flex-col gap-1 text-sm">How often<select id="ap-freq" name="frequency" defaultValue={s.frequency} className={inputCls}><option value="daily">Every day</option><option value="weekly">Every week</option><option value="monthly">Every month</option></select></label>
          <label className="flex min-h-11 items-center gap-3 text-base"><input type="checkbox" name="refresh" defaultChecked={s.researchRefresh} className="size-6 shrink-0" />Re-research businesses whose findings have gone stale (uses your research budget)</label>
          <label htmlFor="ap-days" className="flex flex-col gap-1 text-sm">Consider findings stale after (days)<input id="ap-days" name="days" type="number" min={14} max={365} defaultValue={s.researchRefreshDays} className={inputCls} /></label>
          <label className="flex min-h-11 items-center gap-3 text-base"><input type="checkbox" name="notify" defaultChecked={s.notifyDailySummary} className="size-6 shrink-0" />Tell me about the daily summary</label>
          <label htmlFor="ap-ch" className="flex flex-col gap-1 text-sm">Where<select id="ap-ch" name="channel" defaultValue={s.notifyChannel} className={inputCls}><option value="in_app">Here in the app</option><option value="email">Email (not switched on yet)</option></select></label>
          {canControl && <button type="submit" className={buttonCls}>{busy ? "Saving…" : "Save settings"}</button>}
        </fieldset>
        {!canControl && <p className="text-sm text-muted">Only owners and admins can change these.</p>}
        <ErrorText message={error} />
        {saved && <p role="status" className="text-sm text-accent">Saved.</p>}
      </form>
      {canControl && (
        <div>
          {s.paused ? <button type="button" disabled={busy} className={buttonCls} onClick={() => void run(() => trpc.scout.pauseContinuous.mutate({ orgId, paused: false }))}>Resume</button>
            : <button type="button" disabled={busy} className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base" onClick={() => void run(() => trpc.scout.pauseContinuous.mutate({ orgId, paused: true, reason: "Paused by you" }))}>Pause</button>}
          <p className="mt-2 text-sm text-muted">{s.paused ? `Paused${s.pauseReason ? `: ${s.pauseReason}` : ""}. Nothing is due while paused.` : "Pausing keeps your settings and stops anything from becoming due."}</p>
        </div>
      )}
    </div>
  );
}
