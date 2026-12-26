"use client";
import { useEffect, useState } from "react";
import type { MapsAutopilotPass, MapsAutopilotView, MapsSaveResult, MapsSearchResult, MapsStatus } from "@wos/core";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, Card, ErrorText, inputCls, quietButtonCls } from "../../../../ui";

/**
 * Business map search (Firecrawl). Staff search by business type and place, read the listings, and save the ones they want as leads in the CRM.
 * Nothing here contacts anyone. Shown only to staff; hidden when the search is unavailable to this user.
 */
export function MapsSearch({ orgId }: { orgId: string }) {
  const [status, setStatus] = useState<MapsStatus | null>(null);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<MapsSearchResult | null>(null);
  const [saved, setSaved] = useState<Record<string, MapsSaveResult>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { trpc.scout.mapsStatus.query({ orgId }).then(setStatus).catch(() => setStatus(null)); }, [orgId]);
  if (!status) return null;

  async function search() {
    setBusy("search"); setError(null);
    try { const r = await trpc.scout.mapsSearch.mutate({ orgId, query }); setResult(r); setSaved({}); setStatus((s) => (s ? { ...s, searchesToday: r.searchesToday } : s)); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }
  async function save(key: string) {
    if (!result) return; setBusy(key); setError(null);
    try { const r = await trpc.scout.mapsSave.mutate({ orgId, searchId: result.searchId, key }); setSaved((m) => ({ ...m, [key]: r })); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }
  const left = Math.max(0, status.dailyLimit - status.searchesToday);

  return (
    <div className="mt-6" data-testid="maps-search">
      <Card title="Search businesses on the map">
        <p className="text-base text-muted">Find local businesses by type and place, then save the ones you want as leads. Listings come from {status.providerLabel}; check details before you rely on them. Nothing is sent to the businesses.</p>
        {status.reason ? <p className="mt-3 text-base" data-testid="maps-unavailable">{status.reason}</p> : (
          <form className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); void search(); }}>
            <label className="flex flex-1 flex-col gap-1 text-base">Business type and place
              <input className={inputCls} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="auto body shop Smyrna GA" maxLength={120} data-testid="maps-query" />
            </label>
            <button type="submit" className={buttonCls} disabled={busy !== null || query.trim().length < 3 || left === 0} data-testid="maps-search-go">{busy === "search" ? "Searching…" : "Search"}</button>
          </form>
        )}
        <p className="mt-2 text-sm text-muted">{left} of {status.dailyLimit} searches left today. {status.provider === "apify_google_places" ? `$${status.usdThisMonth.toFixed(2)} of $${status.monthlyUsd.toFixed(2)} Apify budget used this month.` : `${status.creditsThisMonth} of ${status.monthlyCredits} Firecrawl credits used this month.`}</p>
        <ErrorText message={error} />
      </Card>
      {result ? (
        <div className="mt-4" data-testid="maps-results">
          {result.notes.map((n) => <p key={n} className="mb-2 text-sm text-muted">{n}</p>)}
          {result.businesses.length === 0 ? <p className="text-base">No businesses found for “{result.query}”.</p> : (
            <ul className="flex flex-col gap-3">
              {result.businesses.map((b) => {
                const s = saved[b.key];
                return (
                  <li key={b.key} className="rounded-lg border border-line p-4" data-testid="maps-business">
                    <p className="text-base font-medium">{b.name}</p>
                    <p className="text-sm text-muted">{[b.categories.slice(0, 2).join(", "), b.address].filter(Boolean).join(" · ")}</p>
                    <p className="text-sm text-muted">
                      {b.rating !== null ? `${b.rating} stars (${b.reviewCount ?? 0} reviews)` : "No rating"}
                      {b.phone ? ` · ${b.phone}` : ""}
                      {b.status === "temporarily_closed" ? " · Temporarily closed" : ""}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-3">
                      {b.website ? <a className="inline-flex min-h-11 items-center text-accent underline" href={b.website} target="_blank" rel="noopener noreferrer nofollow">Website</a> : null}
                      {s ? <a className="inline-flex min-h-11 items-center text-accent underline" href={s.links.deal ?? s.links.contact} data-testid="maps-saved">{s.existingCustomer ? "Already a customer, lead added" : "Saved as a lead"}</a>
                        : <button type="button" className={quietButtonCls} onClick={() => void save(b.key)} disabled={busy !== null} data-testid="maps-save">{busy === b.key ? "Saving…" : "Save as lead"}</button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
      {status.enabled ? <MapsAutopilot orgId={orgId} /> : null}
    </div>
  );
}

const SLOTS = 5;
/** Saved searches the worker runs about once a week. New businesses become leads; their websites are read. Nothing contacts anyone. */
function MapsAutopilot({ orgId }: { orgId: string }) {
  const [view, setView] = useState<MapsAutopilotView | null>(null);
  const [queries, setQueries] = useState<string[]>(Array(SLOTS).fill(""));
  const [enabled, setEnabled] = useState(false);
  const [research, setResearch] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ran, setRan] = useState<MapsAutopilotPass | null>(null);
  const load = (v: MapsAutopilotView) => { setView(v); setEnabled(v.enabled); setResearch(v.research); setQueries([...v.searches.map((s) => s.query), ...Array(SLOTS).fill("")].slice(0, SLOTS)); };
  useEffect(() => { trpc.scout.mapsAutopilot.query({ orgId }).then(load).catch(() => setView(null)); }, [orgId]);
  if (!view) return null;

  async function save() {
    setBusy("save"); setError(null);
    try { await trpc.scout.mapsAutopilotSave.mutate({ orgId, enabled, research, queries: queries.filter((q) => q.trim()) }); load(await trpc.scout.mapsAutopilot.query({ orgId })); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }
  async function runNow() {
    setBusy("run"); setError(null);
    try { setRan(await trpc.scout.mapsAutopilotRunNow.mutate({ orgId })); load(await trpc.scout.mapsAutopilot.query({ orgId })); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }

  return (
    <div className="mt-4" data-testid="maps-autopilot">
      <Card title="Lead autopilot">
        <p className="text-base text-muted">Save up to five searches. Nodwright runs each one about once a week, adds new businesses as leads, and reads their websites. It never contacts anyone; you approve any outreach.</p>
        <div className="mt-3 flex flex-col gap-2">
          {queries.map((q, n) => (
            <label key={n} className="flex flex-col gap-1 text-base">Search {n + 1}
              <input className={inputCls} value={q} maxLength={120} disabled={!view.canEdit} placeholder={n === 0 ? "auto body shop Smyrna GA" : ""}
                onChange={(e) => setQueries((xs) => xs.map((x, k) => (k === n ? e.target.value : x)))} data-testid={`autopilot-query-${n}`} />
            </label>
          ))}
        </div>
        <label className="mt-3 flex min-h-11 items-center gap-2 text-base"><input type="checkbox" checked={research} disabled={!view.canEdit} onChange={(e) => setResearch(e.target.checked)} /> Read new leads' websites</label>
        <label className="flex min-h-11 items-center gap-2 text-base"><input type="checkbox" checked={enabled} disabled={!view.canEdit} onChange={(e) => setEnabled(e.target.checked)} data-testid="autopilot-enabled" /> Autopilot on</label>
        {view.canEdit ? (
          <div className="mt-2 flex flex-wrap gap-3">
            <button type="button" className={buttonCls} onClick={() => void save()} disabled={busy !== null} data-testid="autopilot-save">{busy === "save" ? "Saving…" : "Save"}</button>
            {view.enabled ? <button type="button" className={quietButtonCls} onClick={() => void runNow()} disabled={busy !== null} data-testid="autopilot-run">{busy === "run" ? "Running…" : "Run now"}</button> : null}
          </div>
        ) : <p className="mt-2 text-sm text-muted">Only an owner or admin can change the autopilot.</p>}
        <ErrorText message={error} />
        {view.searches.length ? (
          <ul className="mt-3 flex flex-col gap-1 text-sm text-muted">
            {view.searches.map((s) => <li key={s.id}>{s.query}: {s.lastResult ? `last run ${s.lastResult.at.slice(0, 10)}, ${s.lastResult.found} found, ${s.lastResult.saved} new leads${s.lastResult.error ? ` (${s.lastResult.error.replace(/_/g, " ")})` : ""}` : "not run yet"}</li>)}
          </ul>
        ) : null}
        <p className="mt-2 text-sm text-muted">{view.creditsThisMonth} of {view.monthlyCredits} Firecrawl credits used this month.{view.nextRunDue ? ` Next search due ${view.nextRunDue.slice(0, 10)}.` : ""}</p>
        {ran ? <p className="mt-2 text-sm" data-testid="autopilot-ran">{ran.status === "ran" ? `Done: ${ran.saved} new leads, ${ran.researched} websites read.` : ran.status === "nothing_due" ? "Nothing is due yet. Each search runs once a week." : `Not run: ${ran.status.replace(/_/g, " ")}.`}</p> : null}
      </Card>
    </div>
  );
}
