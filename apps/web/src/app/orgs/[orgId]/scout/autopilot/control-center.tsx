"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls } from "../../../../ui";

type Control = { key: string; title: string; does: string; needs: string; cannot: string; limit: string };
type Settings = { researchAutomation: boolean; messagePreparation: boolean; communicationExecution: boolean; followupAutomation: boolean; approvedCategories: string[]; dailyDraftLimit: number; dailySendLimit: number; dailyResearchLimit: number; followupAfterDays: number };
type Props = { orgId: string; settings: Settings; controls: Control[]; categories: string[]; discoveryOn: boolean; liveSending: boolean; canControl: boolean; canWork: boolean };

const SWITCH: Record<string, keyof Settings | null> = { discovery: null, research: "researchAutomation", message_preparation: "messagePreparation", communication: "communicationExecution", followup: "followupAutomation" };

/** Five separate permissions, each off until you turn it on. Turning one on never turns on another. Nothing here can contact anyone: sending reaches only a labelled test provider. */
export function ControlCenter({ orgId, settings: s, controls, categories, discoveryOn, liveSending, canControl, canWork }: Props) {
  const router = useRouter(); const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [note, setNote] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, done?: string) => { setError(null); setNote(null); setBusy(true); try { await fn(); if (done) setNote(done); router.refresh(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); } };
  const patch = (p: Partial<Settings>) => run(() => trpc.scout.updateAutopilot.mutate({ orgId, patch: p }), "Saved.");
  const toggleCat = (c: string) => patch({ approvedCategories: s.approvedCategories.includes(c) ? s.approvedCategories.filter((x) => x !== c) : [...s.approvedCategories, c] });
  return (
    <div className="grid gap-5">
      <p role="note" className="rounded-md border border-line p-3 text-sm">{liveSending ? "Live sending is available." : "Live sending does not exist in this release. “Send” hands a draft to a labelled test provider and nothing reaches the business."}</p>
      <ul className="grid gap-3" aria-label="Autopilot permissions">
        {controls.map((c) => {
          const k = SWITCH[c.key]; const on = k ? Boolean(s[k]) : discoveryOn;
          return (
            <li key={c.key} className="rounded-md border border-line p-3" data-control={c.key}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-medium">{c.title}</h3>
                {k ? (
                  <label className="flex min-h-11 items-center gap-2 text-base"><input type="checkbox" className="size-6 shrink-0" checked={on} disabled={!canControl || busy} aria-label={`${c.title}: ${on ? "on" : "off"}`} onChange={(e) => void patch({ [k]: e.target.checked })} />{on ? "On" : "Off"}</label>
                ) : <span className="text-base text-muted">{on ? "On (set under Scheduled discovery)" : "Off (set under Scheduled discovery)"}</span>}
              </div>
              <dl className="mt-2 grid gap-1 text-sm">
                <div><dt className="inline font-medium">What it does: </dt><dd className="inline text-muted">{c.does}</dd></div>
                <div><dt className="inline font-medium">What it needs: </dt><dd className="inline text-muted">{c.needs}</dd></div>
                <div><dt className="inline font-medium">What it cannot do: </dt><dd className="inline text-muted">{c.cannot}</dd></div>
                <div><dt className="inline font-medium">Limit: </dt><dd className="inline text-muted">{c.limit}</dd></div>
              </dl>
            </li>
          );
        })}
      </ul>
      <fieldset disabled={!canControl || busy} className="grid gap-2">
        <legend className="font-medium">Customer categories you approve</legend>
        {categories.length === 0 ? <p className="text-base text-muted">No categories yet. They appear once businesses have been added from a scan.</p> : categories.map((c) => (
          <label key={c} className="flex min-h-11 items-center gap-3 text-base"><input type="checkbox" className="size-6 shrink-0" checked={s.approvedCategories.includes(c)} onChange={() => void toggleCat(c)} />{c.replace(/_/g, " ")}</label>
        ))}
        <p className="text-sm text-muted">With none approved, research and drafts stay blocked.</p>
      </fieldset>
      <form className="grid gap-3 sm:max-w-lg" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void patch({ dailyResearchLimit: Number(f.get("r")), dailyDraftLimit: Number(f.get("d")), dailySendLimit: Number(f.get("s")), followupAfterDays: Number(f.get("f")) }); }}>
        <fieldset disabled={!canControl || busy} className="grid gap-3">
          <legend className="font-medium">Daily limits</legend>
          <label htmlFor="lim-r" className="flex flex-col gap-1 text-sm">Businesses researched per day<input id="lim-r" name="r" type="number" min={1} max={100} defaultValue={s.dailyResearchLimit} className={inputCls} /></label>
          <label htmlFor="lim-d" className="flex flex-col gap-1 text-sm">Drafts prepared per day<input id="lim-d" name="d" type="number" min={1} max={50} defaultValue={s.dailyDraftLimit} className={inputCls} /></label>
          <label htmlFor="lim-s" className="flex flex-col gap-1 text-sm">Approved drafts sent per day<input id="lim-s" name="s" type="number" min={1} max={50} defaultValue={s.dailySendLimit} className={inputCls} /></label>
          <label htmlFor="lim-f" className="flex flex-col gap-1 text-sm">Days to wait before a follow-up draft<input id="lim-f" name="f" type="number" min={3} max={60} defaultValue={s.followupAfterDays} className={inputCls} /></label>
          {canControl && <button type="submit" className={buttonCls}>Save limits</button>}
        </fieldset>
        {!canControl && <p className="text-sm text-muted">Only owners and admins can change these.</p>}
      </form>
      {canWork && (
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={busy} className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base" onClick={() => void run(async () => { const r = await trpc.scout.runAutoResearch.mutate({ orgId }); setNote(r.queued ? `${r.queued} businesses queued for research.` : "Nothing was queued. See the history below for why."); })}>Queue research now</button>
          <button type="button" disabled={busy} className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base" onClick={() => void run(async () => { const r = await trpc.scout.runFollowUps.mutate({ orgId }); setNote(`${r.prepared} follow-up drafts prepared.`); })}>Prepare follow-ups now</button>
        </div>
      )}
      <ErrorText message={error} />
      {note && <p role="status" className="text-sm text-accent">{note}</p>}
    </div>
  );
}
