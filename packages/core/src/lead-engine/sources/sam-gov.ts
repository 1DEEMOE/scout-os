import { fetchOperatorUrl } from "../../security/ssrf";
import type { NormalizedSignal, NormalizedSignalBatch, SignalSource, SourceTarget } from "./types";

/**
 * SAM.gov Contract Opportunities adapter (public Get Opportunities API v2 —
 * https://open.gsa.gov/api/get-opportunities-public-api/). A posted
 * solicitation is the strongest signal the engine can ingest: a buyer
 * STATING demand publicly, with a deadline. Public data, free key.
 *
 * The key is operator-configured (WOS_SAM_GOV_API_KEY) — Darian requests it;
 * workspaces never see it. Until it is set the adapter reports itself
 * unavailable and no fetch is attempted. One page per state per sync: the
 * free tier is rate-limited, and the 30-day window keeps it current.
 */

/** The row shape we read from opportunitiesData (extra fields ignored). */
export interface SamNotice {
  noticeId?: unknown;
  title?: unknown;
  solicitationNumber?: unknown;
  postedDate?: unknown;
  type?: unknown;
  responseDeadLine?: unknown;
  naicsCode?: unknown;
  fullParentPathName?: unknown;
  placeOfPerformance?: { city?: { name?: unknown } | null; state?: { code?: unknown } | null; zip?: unknown } | null;
}

const STATE_RE = /^[A-Z]{2}$/;
const SAM_PAGE_LIMIT = 500;
/** Demand notice types: solicitation, combined, presolicitation, sources sought. No awards — an award is demand already spent. */
const SAM_PTYPES = "o,k,p,r";

const asText = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** MM/dd/yyyy, the format the public API requires. */
export function samDate(d: Date): string {
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${mm}/${dd}/${d.getUTCFullYear()}`;
}

export function samQueryUrl(apiKey: string, state: string, since: Date, now: Date): string {
  const params = new URLSearchParams({
    api_key: apiKey,
    postedFrom: samDate(since),
    postedTo: samDate(now),
    ptype: SAM_PTYPES,
    state: state.toUpperCase(),
    limit: String(SAM_PAGE_LIMIT),
    offset: "0",
  });
  return `https://api.sam.gov/opportunities/v2/search?${params.toString()}`;
}

/**
 * Notices → signals, honestly: no notice id, no two-letter place-of-
 * performance state, or no parseable posted date means a refusal with a plain
 * reason — a notice we cannot locate or date is not a signal.
 */
export function normalizeSamNotices(rows: SamNotice[]): NormalizedSignalBatch {
  const signals: NormalizedSignal[] = [];
  const rejected: { ref: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const noticeId = asText(row.noticeId);
    if (!noticeId) {
      rejected.push({ ref: asText(row.title).slice(0, 60) || "(no title)", reason: "row has no notice id" });
      continue;
    }
    if (seen.has(noticeId)) {
      rejected.push({ ref: noticeId, reason: "duplicate notice in this page" });
      continue;
    }
    seen.add(noticeId);
    const state = asText(row.placeOfPerformance?.state?.code).toUpperCase();
    if (!STATE_RE.test(state)) {
      rejected.push({ ref: noticeId, reason: "no two-letter place-of-performance state" });
      continue;
    }
    const posted = new Date(asText(row.postedDate));
    if (Number.isNaN(posted.getTime())) {
      rejected.push({ ref: noticeId, reason: "posted date is not a date" });
      continue;
    }
    const title = asText(row.title).slice(0, 120) || "Untitled notice";
    const city = asText(row.placeOfPerformance?.city?.name).slice(0, 80);
    const type = asText(row.type) || "Notice";
    const deadline = asText(row.responseDeadLine);
    const agency = asText(row.fullParentPathName).split(".")[0]?.trim() ?? "";
    const sol = asText(row.solicitationNumber);
    signals.push({
      kind: "bid_notice",
      eventAt: posted,
      location: (city ? `${city}, ${state}` : `${state} (place of performance)`).slice(0, 200),
      county: "", // the public search payload does not carry PoP county
      state,
      lat: null,
      lon: null,
      magnitude: null,
      magnitudeUnit: null,
      comments: `${title} — ${type}${sol ? ` ${sol}` : ""}${agency ? `, ${agency}` : ""}${deadline ? `; respond by ${deadline.slice(0, 10)}` : ""}`.slice(0, 400),
      externalRef: `sam:${noticeId}`.slice(0, 200),
    });
  }
  return { signals, rejected };
}

export const samGovSource: SignalSource = {
  id: "sam_gov",
  label: "Federal contract opportunities (SAM.gov)",
  dbKind: "sam_gov",
  kinds: ["bid_notice"],
  flag: "lead_src_sam",
  license: { name: "US public procurement data", url: "https://open.gsa.gov/api/get-opportunities-public-api/" },
  usageRights: "Public government data via the official Get Opportunities API.",
  confidence: "Official postings, as published",
  limitations: "A solicitation proves a buyer is buying, not that any specific local business should chase it. Free keys are rate-limited; sync pulls one page per state per day.",
  freshness: "Notices as posted; sync covers the last 30 days.",
  coverage: "US federal solicitations with a stated place of performance.",
  isAvailable: () => !!process.env.WOS_SAM_GOV_API_KEY?.trim(),
  disabledReason: () =>
    process.env.WOS_SAM_GOV_API_KEY?.trim()
      ? null
      : "Set WOS_SAM_GOV_API_KEY — a free public API key from sam.gov. The operator requests it; workspaces never see it.",
  fetchTargets: (area) =>
    area.states.map((state) => ({ state: state.toUpperCase(), county: "", label: `${state.toUpperCase()} federal notices` })),
  fetch: async (target: SourceTarget, now: Date): Promise<NormalizedSignalBatch> => {
    if (process.env.WOS_MOCK_MODE === "1") return { signals: [], rejected: [] };
    const key = process.env.WOS_SAM_GOV_API_KEY?.trim();
    if (!key) return { signals: [], rejected: [{ ref: target.label, reason: "API key is not configured" }] };
    const since = new Date(now.getTime() - 30 * 86_400_000);
    const res = await fetchOperatorUrl(samQueryUrl(key, target.state, since, now), {});
    if (!res.ok) return { signals: [], rejected: [{ ref: target.label, reason: `SAM.gov returned ${res.status}` }] };
    const payload = (await res.json()) as { opportunitiesData?: SamNotice[]; totalRecords?: number };
    const rows = Array.isArray(payload.opportunitiesData) ? payload.opportunitiesData : [];
    const batch = normalizeSamNotices(rows);
    if ((payload.totalRecords ?? 0) > rows.length && rows.length >= SAM_PAGE_LIMIT) {
      batch.rejected.push({ ref: target.label, reason: `more notices exist (${payload.totalRecords} total); the free tier pulls one page per sync` });
    }
    return batch;
  },
};
