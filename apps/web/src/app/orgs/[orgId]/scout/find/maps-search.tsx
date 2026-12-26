"use client";
import { useEffect, useState } from "react";
import type { MapsSaveResult, MapsSearchResult, MapsStatus } from "@wos/core";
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
        <p className="text-base text-muted">Find local businesses by type and place, then save the ones you want as leads. Listings come through Firecrawl; check details before you rely on them. Nothing is sent to the businesses.</p>
        {status.reason ? <p className="mt-3 text-base" data-testid="maps-unavailable">{status.reason}</p> : (
          <form className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); void search(); }}>
            <label className="flex flex-1 flex-col gap-1 text-base">Business type and place
              <input className={inputCls} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="auto body shop Smyrna GA" maxLength={120} data-testid="maps-query" />
            </label>
            <button type="submit" className={buttonCls} disabled={busy !== null || query.trim().length < 3 || left === 0} data-testid="maps-search-go">{busy === "search" ? "Searching…" : "Search"}</button>
          </form>
        )}
        <p className="mt-2 text-sm text-muted">{left} of {status.dailyLimit} searches left today.</p>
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
    </div>
  );
}
