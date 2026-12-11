import { evaluateNotice, fetchAllNotices, parseDeadline, reconcileNotices, SAM_HOST, type HttpFn, type SamNotice, type SamProfile } from "../../discovery/sam-gov";
import { checkSourceUse } from "../sources";
import type { IngestInput } from "../index-store";
import { AdapterRefused, guardedFetch, RateLimiter, type Cost, type FetchImpl } from "./safe-http";
import { nextHealth, UNPROBED, type AdapterHealth, type AdapterParams, type AdapterRun, type SourceAdapter } from "./types";

/**
 * SAM.gov adapter: wraps the existing connector (request building, parsing, evaluation, reconciliation); it does not duplicate them. LIVE access is refused by the source policy
 * today (status needs_owner_key), so `run` returns `disabled` without any network call. Two ways to run it:
 *  - live: needs an owner-created key AND source status "enabled" AND owner authorization (none of which exist). Goes through guardedFetch (host api.sam.gov only).
 *  - replay: a RECORDED or SYNTHETIC payload is supplied; the output is tagged with the synthetic fixture source id, so it can only enter a fixture-mode index and can never be mistaken for live data.
 * Only an open, relevant, eligible solicitation with time to respond becomes demand. Early signals, awards, closed, expired, unrelated and ineligible notices are skipped with a reason.
 */
export interface SamAdapterOptions { apiKey?: string; fetchImpl?: FetchImpl; replay?: HttpFn; profile: SamProfile; previous?: ReadonlyMap<string, { hash: string; active: boolean | null }>; health?: AdapterHealth; limiter?: RateLimiter }

const isoDate = (s: string | null): string | null => { if (!s) return null; const d = new Date(s); return Number.isNaN(+d) ? null : d.toISOString(); };

export function noticeToIngest(n: SamNotice, tenantId: string, retrievedAt: string, sourceId: string): IngestInput {
  const deadline = parseDeadline(n.responseDeadline);
  return { tenantId, sourceId, sourceRecordId: n.noticeId, evidenceKind: "procurement_notice", title: n.title, evidenceExcerpt: `${n.agency ?? "Federal agency"} solicitation${n.solicitationNumber ? " " + n.solicitationNumber : ""}: ${n.title}`.slice(0, 400),
    evidenceUrl: n.link, requestedService: n.title, organizationName: n.agency, areaText: [n.placeCity, n.placeState].filter(Boolean).join(", ") || null, location: null, publishedAt: isoDate(n.postedDate), expiresAt: deadline && !Number.isNaN(+deadline) ? deadline.toISOString() : null,
    retrievedAt, commercial: true, requiredQualifications: n.setAside && n.setAside.toUpperCase() !== "NONE" ? [`set-aside: ${n.setAside}`] : [] };
}

export class SamAdapter implements SourceAdapter {
  readonly sourceId = "sam_gov";
  readonly mode: "fixture" | "live";
  constructor(private readonly o: SamAdapterOptions) { this.mode = o.replay ? "fixture" : "live"; }
  async run(p: AdapterParams): Promise<AdapterRun> {
    const cost: Cost = { requests: 0, bytes: 0, usd: 0 }; const prevH = this.o.health ?? UNPROBED;
    const empty = (status: AdapterRun["status"], problems: string[], health = prevH): AdapterRun => ({ sourceId: this.sourceId, status, records: [], skipped: [], problems, cost, health, withdrawals: [] });
    if (!this.o.replay) {
      const use = checkSourceUse("sam_gov", "live"); if (!use.ok) return empty("disabled", [use.reason ?? "source not enabled"]);
      if (!this.o.apiKey || !this.o.fetchImpl) return empty("disabled", ["no key or transport configured"]);
    }
    const f = this.o.fetchImpl; const key = this.o.apiKey;
    const http: HttpFn = this.o.replay ?? (async (url) => {
      const r = await guardedFetch(url, f!, { sourceId: "sam_gov", mode: "live", allowedHosts: [SAM_HOST], cost, budget: { maxRequests: p.maxRequests, maxUsd: p.maxUsd }, signal: p.signal, limiter: this.o.limiter });
      let json: unknown; try { json = JSON.parse(r.text); } catch { json = null; }
      return { status: r.status, json };
    });
    const apiKey = this.o.replay ? (key ?? "synthetic-replay-key") : key;
    const from = new Date(p.now.getTime() - 30 * 86_400_000);
    let out; try { out = await fetchAllNotices({ postedFrom: from, postedTo: p.now, naics: p.naics ?? this.o.profile.naics, state: p.region.states[0] }, apiKey, http, { maxRequests: p.maxRequests }); }
    catch (e) { const why = e instanceof AdapterRefused ? `${e.code}: ${e.message}` : "unexpected failure"; return empty("failed", [why], nextHealth(prevH, false, p.now, why)); }
    if (this.o.replay) cost.requests = out.requests;
    const sourceId = this.o.replay ? "fixture_procurement" : "sam_gov"; const retrievedAt = p.now.toISOString();
    const records: IngestInput[] = []; const skipped: { id: string; reason: string }[] = [];
    for (const n of out.notices) {
      const ev = evaluateNotice(n, this.o.profile, p.now, retrievedAt);
      if (ev.verdict === "actionable") records.push(noticeToIngest(n, p.tenantId, retrievedAt, sourceId)); else skipped.push({ id: n.noticeId, reason: `${ev.verdict}: ${ev.reasons[0] ?? ""}` });
    }
    const withdrawals = this.o.previous ? reconcileNotices(this.o.previous, out.notices, out.status === "succeeded").filter((e) => e.event === "became_inactive" || e.event === "no_longer_returned").map((e) => e.noticeId) : [];
    const ok = out.status === "succeeded" || out.status === "partial";
    return { sourceId: this.sourceId, status: out.status, records, skipped, problems: out.problems, cost, health: nextHealth(prevH, ok, p.now, ok ? "recorded or live response parsed" : out.problems[0] ?? "failed"), withdrawals };
  }
}
