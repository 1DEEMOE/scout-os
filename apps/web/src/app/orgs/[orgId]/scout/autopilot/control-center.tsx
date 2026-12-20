"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls } from "../../../../ui";
import { humanCategory, type CapabilityStatus } from "./status";
import { StatusMark } from "./status-mark";

type Settings = { researchAutomation: boolean; messagePreparation: boolean; communicationExecution: boolean; followupAutomation: boolean; approvedCategories: string[]; dailyDraftLimit: number; dailySendLimit: number; dailyResearchLimit: number; followupAfterDays: number };
export type CapabilityRow = { key: string; title: string; plain: string; does: string; needs: string; cannot: string; limit: string; on: boolean; status: CapabilityStatus; last: { label: string; at: string; reason: string } | null; note?: string };

const SWITCH: Record<string, keyof Settings | null> = { discovery: null, research: "researchAutomation", message_preparation: "messagePreparation", communication: "communicationExecution", followup: "followupAutomation" };

function useSave(orgId: string) {
  const router = useRouter(); const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [note, setNote] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, done?: string) => { setError(null); setNote(null); setBusy(true); try { await fn(); if (done) setNote(done); router.refresh(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); } };
  const patch = (p: Partial<Settings>) => run(() => trpc.scout.updateAutopilot.mutate({ orgId, patch: p }), "Saved.");
  return { run, patch, busy, error, note, setNote };
}

/**
 * The five capabilities. Each is a separate permission that is off until you turn it on, and turning one on never turns on another.
 * The status line says what is actually true now, which can differ from the switch.
 */
export function Capabilities({ orgId, rows, canControl, canWork }: { orgId: string; settings: Settings; rows: CapabilityRow[]; canControl: boolean; canWork: boolean }) {
  const { run, patch, busy, error, note, setNote } = useSave(orgId);
  return (
    <div className="grid gap-4">
      <ul className="divide-y divide-line" aria-label="Autopilot permissions">
        {rows.map((c) => {
          const k = SWITCH[c.key];
          return (
            <li key={c.key} className="py-4 first:pt-0 last:pb-0" data-control={c.key}>
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-64">
                  <h3 className="font-semibold">{c.title}</h3>
                  <p className="text-base text-muted">{c.plain}</p>
                </div>
                {k ? (
                  <label className="flex min-h-11 items-center gap-2 text-base"><input type="checkbox" className="size-6 shrink-0" checked={c.on} disabled={!canControl || busy} aria-label={`${c.title}: ${c.on ? "on" : "off"}`} onChange={(e) => void patch({ [k]: e.target.checked })} />{c.on ? "On" : "Off"}</label>
                ) : <span className="text-base text-muted">Set under Advanced settings</span>}
              </div>
              <p className="mt-2 text-base"><StatusMark kind={c.status.kind}>{c.status.label}</StatusMark><span className="text-muted"> · {c.status.detail}</span></p>
              {c.note && <p className="mt-1 text-sm text-muted">{c.note}</p>}
              {c.last && <p className="mt-1 text-sm text-muted">Last attempt: {c.last.label} · {c.last.at}. {c.last.reason}</p>}
              <details className="mt-1">
                <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-accent underline decoration-accent/40 underline-offset-4">What it does and needs</summary>
                <dl className="grid gap-1 pb-2 text-sm">
                  <div><dt className="inline font-medium">What it does: </dt><dd className="inline text-muted">{c.does}</dd></div>
                  <div><dt className="inline font-medium">What it needs: </dt><dd className="inline text-muted">{c.needs}</dd></div>
                  <div><dt className="inline font-medium">What it cannot do: </dt><dd className="inline text-muted">{c.cannot}</dd></div>
                  <div><dt className="inline font-medium">Limit: </dt><dd className="inline text-muted">{c.limit}</dd></div>
                </dl>
              </details>
              {canWork && c.key === "research" && (
                <button type="button" disabled={busy} className="mt-1 inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base" onClick={() => void run(async () => { const r = await trpc.scout.runAutoResearch.mutate({ orgId }); setNote(r.queued ? `${r.queued} businesses queued for research.` : "Nothing was queued. See the history below for why."); })}>Queue research now</button>
              )}
              {canWork && c.key === "followup" && (
                <button type="button" disabled={busy} className="mt-1 inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base" onClick={() => void run(async () => { const r = await trpc.scout.runFollowUps.mutate({ orgId }); setNote(`${r.prepared} follow-up drafts prepared.`); })}>Prepare follow-ups now</button>
              )}
            </li>
          );
        })}
      </ul>
      {!canControl && <p className="text-sm text-muted">Only owners and admins can change these switches.</p>}
      <ErrorText message={error} />
      {note && <p role="status" className="text-sm text-accent">{note}</p>}
    </div>
  );
}

/** Which customers Autopilot may work on, and how much it may do in a day. Enforcement is unchanged and happens on the server. */
export function Rules({ orgId, settings: s, categories, exclusions, approvalDays, canControl }: { orgId: string; settings: Settings; categories: string[]; exclusions: { name: string; reason: string | null }[]; approvalDays: number; canControl: boolean }) {
  const { patch, busy, error, note } = useSave(orgId);
  const toggleCat = (c: string) => patch({ approvedCategories: s.approvedCategories.includes(c) ? s.approvedCategories.filter((x) => x !== c) : [...s.approvedCategories, c] });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="grid content-start gap-5">
        <fieldset disabled={!canControl || busy} className="grid gap-1">
          <legend className="font-medium">Customer categories you approve</legend>
          {categories.length === 0 ? <p className="text-base text-muted">No categories yet. They appear once businesses have been added from a scan.</p> : categories.map((c) => (
            <label key={c} className="flex min-h-11 items-center gap-3 text-base"><input type="checkbox" className="size-6 shrink-0" checked={s.approvedCategories.includes(c)} onChange={() => void toggleCat(c)} />{humanCategory(c)}</label>
          ))}
          <p className="text-sm text-muted">With none approved, research and drafts stay blocked.</p>
        </fieldset>
        <div>
          <h3 className="font-medium">Excluded businesses</h3>
          {exclusions.length === 0 ? <p className="mt-1 text-base text-muted">None. A business you exclude is left out of all automation.</p> : (
            <ul className="mt-1 grid gap-1 text-base">{exclusions.map((x) => <li key={x.name}>{x.name}{x.reason ? <span className="text-muted"> · {x.reason}</span> : null}</li>)}</ul>
          )}
        </div>
        <div>
          <h3 className="font-medium">Approval</h3>
          <p className="mt-1 text-base text-muted">Every message needs your approval of its exact text. An approval stays valid for {approvalDays} days, and permission to contact is checked again when it is approved and when it is sent. A business on your do-not-contact list is never sent to.</p>
        </div>
      </div>
      <form className="grid content-start gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void patch({ dailyResearchLimit: Number(f.get("r")), dailyDraftLimit: Number(f.get("d")), dailySendLimit: Number(f.get("s")), followupAfterDays: Number(f.get("f")) }); }}>
        <fieldset disabled={!canControl || busy} className="grid gap-3">
          <legend className="font-medium">Daily limits</legend>
          <label htmlFor="lim-r" className="flex flex-col gap-1 text-sm">Businesses researched per day<input id="lim-r" name="r" type="number" min={1} max={100} defaultValue={s.dailyResearchLimit} className={inputCls} /></label>
          <label htmlFor="lim-d" className="flex flex-col gap-1 text-sm">Drafts prepared per day<input id="lim-d" name="d" type="number" min={1} max={50} defaultValue={s.dailyDraftLimit} className={inputCls} /></label>
          <label htmlFor="lim-s" className="flex flex-col gap-1 text-sm">Approved drafts sent per day<input id="lim-s" name="s" type="number" min={1} max={50} defaultValue={s.dailySendLimit} className={inputCls} /></label>
          <label htmlFor="lim-f" className="flex flex-col gap-1 text-sm">Days to wait before a follow-up draft<input id="lim-f" name="f" type="number" min={3} max={60} defaultValue={s.followupAfterDays} className={inputCls} /></label>
          {canControl && <button type="submit" className={`${buttonCls} self-start`}>Save limits</button>}
        </fieldset>
        {!canControl && <p className="text-sm text-muted">Only owners and admins can change these.</p>}
        <p className="text-sm text-muted">Daily limits reset at midnight UTC.</p>
      </form>
      <div className="lg:col-span-2">
        <ErrorText message={error} />
        {note && <p role="status" className="text-sm text-accent">{note}</p>}
      </div>
    </div>
  );
}
