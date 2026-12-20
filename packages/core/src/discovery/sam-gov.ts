import { createHash } from "node:crypto";
import { cleanText } from "./places";

/**
 * SAM.gov Opportunities connector (pure; HTTP is injected). Built against https://open.gsa.gov/api/get-opportunities-public-api/ (re-read 2026-12-06). That page is
 * documentation, not a contract: it contradicts itself in places. Every open point is marked [U] and must be settled against a REAL recorded response before live use.
 * AUTH: the documented mechanism is the query parameter `api_key`. No header option is documented, so none is implemented. The key therefore IS inside the request URL handed
 * to the injected http function. This module never logs, persists or returns it: results and problems carry only the redacted URL, errors pass through redactKey, and the app's
 * HTTP layer must not log request URLs either.
 * Open [U]: whether `offset` is a page index or a record offset (docs: "page index"); whether `ptype`/`ncode` accept lists (docs conflict, so ONE value per request is sent);
 * the path (docs show /opportunities/v2/search and /prod/...); responseDeadLine formats; rate-limit numbers (none documented); how cancelled/deleted notices and amendments
 * appear (not documented; only the latest active version is returned); the meaning of HTTP 401/403/404.
 * Live access is off unless a key is configured.
 * A procurement notice is documented public demand. It is never verified buying intent, and an award notice is never an opportunity.
 */
export const SAM_HOST = "api.sam.gov";
export const SAM_PATH = "/opportunities/v2/search";
export const SAM_NOTICE_TYPES = ["o", "p", "k", "r", "s", "a", "u", "g", "i"] as const;
export type SamPType = (typeof SAM_NOTICE_TYPES)[number];
export const DEFAULT_PTYPES: SamPType[] = ["o", "k"];
const MAX_WINDOW_DAYS = 366;

export interface SamQuery { postedFrom: Date; postedTo: Date; /** ONE notice type per request [U] */ ptype?: SamPType; /** ONE NAICS code (2-6 digits) per request */ naics?: string; /** ONE classification code */ classification?: string; state?: string; setAside?: string; responseDeadlineFrom?: Date; responseDeadlineTo?: Date; limit?: number; page?: number }
const mdY = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}/${d.getUTCFullYear()}`;
export type SamRequest = { ok: true; url: string; redactedUrl: string } | { ok: false; error: string };

export function buildSamRequest(q: SamQuery, apiKey: string | undefined): SamRequest {
  if (!apiKey || !/^\S{8,200}$/.test(apiKey)) return { ok: false, error: "no usable API key is configured, so the connector stays disabled" };
  if (!(q.postedFrom instanceof Date) || !(q.postedTo instanceof Date) || Number.isNaN(+q.postedFrom) || Number.isNaN(+q.postedTo)) return { ok: false, error: "postedFrom and postedTo are required dates" };
  if (q.postedTo < q.postedFrom) return { ok: false, error: "postedTo is before postedFrom" };
  if ((+q.postedTo - +q.postedFrom) / 86_400_000 > MAX_WINDOW_DAYS) return { ok: false, error: "the posted-date window may not exceed one year" };
  const limit = q.limit ?? 100; if (!Number.isInteger(limit) || limit < 1 || limit > 1000) return { ok: false, error: "limit must be 1 to 1000" };
  const page = q.page ?? 0; if (!Number.isInteger(page) || page < 0 || page > 10_000) return { ok: false, error: "page must be a non-negative integer" };
  const ptype = q.ptype ?? "o"; if (!SAM_NOTICE_TYPES.includes(ptype)) return { ok: false, error: "unsupported notice type" };
  if ((q.naics !== undefined && !/^\d{2,6}$/.test(q.naics)) || (q.classification !== undefined && !/^[A-Za-z0-9]{1,4}$/.test(q.classification))) return { ok: false, error: "malformed NAICS or classification code" };
  if (q.state !== undefined && !/^[A-Z]{2}$/.test(q.state)) return { ok: false, error: "state must be a two-letter code" };
  if (q.setAside !== undefined && !/^[A-Za-z0-9]{1,20}$/.test(q.setAside)) return { ok: false, error: "malformed set-aside code" };
  const build = (key: string) => {
    const u = new URL(`https://${SAM_HOST}${SAM_PATH}`);
    u.searchParams.set("api_key", key); u.searchParams.set("postedFrom", mdY(q.postedFrom)); u.searchParams.set("postedTo", mdY(q.postedTo));
    u.searchParams.set("limit", String(limit)); u.searchParams.set("offset", String(page)); u.searchParams.set("ptype", ptype);
    if (q.naics) u.searchParams.set("ncode", q.naics); if (q.classification) u.searchParams.set("ccode", q.classification);
    if (q.state) u.searchParams.set("state", q.state); if (q.setAside) u.searchParams.set("typeOfSetAside", q.setAside);
    if (q.responseDeadlineFrom) u.searchParams.set("rdlfrom", mdY(q.responseDeadlineFrom)); if (q.responseDeadlineTo) u.searchParams.set("rdlto", mdY(q.responseDeadlineTo));
    return u.toString();
  };
  return { ok: true, url: build(apiKey), redactedUrl: build("REDACTED") };
}
export const redactKey = (text: string, apiKey: string | undefined): string => { let t = text.replace(/api_key=[^&\s"']+/gi, "api_key=REDACTED"); if (apiKey) t = t.split(apiKey).join("REDACTED"); return t; };

export interface SamNotice {
  noticeId: string; title: string; solicitationNumber: string | null; agency: string | null; postedDate: string | null; type: string | null; baseType: string | null;
  active: boolean | null; archiveDate: string | null; responseDeadline: string | null; naicsCode: string | null; classificationCode: string | null;
  setAside: string | null; setAsideDescription: string | null; placeState: string | null; placeCity: string | null; link: string | null;
}
const obj = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max = 300) => cleanText(v, max);
export function parseSamResponse(json: unknown): { ok: true; notices: SamNotice[]; totalRecords: number; dropped: number } | { ok: false; error: string } {
  const r = obj(json); if (!r) return { ok: false, error: "response is not an object" };
  if (obj(r.error) || typeof r.error === "string") return { ok: false, error: "the API returned an error" };
  const data = r.opportunitiesData; if (!Array.isArray(data)) return { ok: false, error: "response has no opportunitiesData list: unsupported response shape" };
  const total = typeof r.totalRecords === "number" && Number.isFinite(r.totalRecords) ? r.totalRecords : data.length;
  const notices: SamNotice[] = []; let dropped = 0;
  for (const raw of data) {
    const o = obj(raw); const id = str(o?.noticeId, 80); const title = str(o?.title, 300);
    if (!o || !id || !title) { dropped++; continue; }
    const pop = obj(o.placeOfPerformance); const link = str(o.uiLink, 300);
    notices.push({ noticeId: id, title, solicitationNumber: str(o.solicitationNumber, 80), agency: str(o.fullParentPathName, 200), postedDate: str(o.postedDate, 40), type: str(o.type, 80), baseType: str(o.baseType, 80),
      active: o.active === "Yes" ? true : o.active === "No" ? false : null, archiveDate: str(o.archiveDate, 40), responseDeadline: str(o.responseDeadLine, 40), naicsCode: str(o.naicsCode, 10), classificationCode: str(o.classificationCode, 10),
      setAside: str(o.typeOfSetAside, 30) ?? str(o.setAsideCode, 30), setAsideDescription: str(o.typeOfSetAsideDescription, 200) ?? str(o.setAside, 200), placeState: str(obj(pop?.state)?.code, 4), placeCity: str(obj(pop?.city)?.name, 80), link: link && /^https:\/\//i.test(link) ? link : null });
  }
  return { ok: true, notices, totalRecords: total, dropped };
}

export type NoticeKind = "open_solicitation" | "early_signal" | "award" | "excluded_type" | "unknown_type";
export function noticeKind(n: Pick<SamNotice, "type" | "baseType">): NoticeKind {
  const t = `${n.type ?? ""} ${n.baseType ?? ""}`.toLowerCase();
  if (/award/.test(t)) return "award";
  if (/combined synopsis|solicitation/.test(t) && !/pre-?solicitation/.test(t)) return "open_solicitation";
  if (/pre-?solicitation|sources sought|special notice|intent to bundle/.test(t)) return "early_signal";
  if (/justification|surplus/.test(t)) return "excluded_type";
  return "unknown_type";
}

export interface SamProfile { naics: string[]; classification?: string[]; states?: string[]; /** set-aside statuses the OWNER declares for their own business; never inferred */ declaredSetAsides: string[]; minLeadDays?: number }
export type Verdict = "eligibility_unconfirmed" | "actionable" | "early_signal" | "not_an_opportunity" | "closed" | "expired" | "unrelated" | "ineligible" | "deadline_unknown_or_too_soon";
export interface SamOpportunity {
  notice: SamNotice; kind: NoticeKind; verdict: Verdict; eligibility: "eligible" | "ineligible" | "unknown"; reasons: string[];
  opportunityType: "procurement_opportunity"; buyingIntent: "public_notice_not_verified_intent";
  evidence: { source: "sam_gov_opportunities"; noticeId: string; retrievedAt: string; contentHash: string };
}
/** Date-only deadlines have no stated time zone [U]: read as the START of that day UTC so we never claim more time than the notice may allow. Unparseable text is unknown. */
export function parseDeadline(text: string | null): Date | null {
  if (!text) return null; const t = text.trim();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(t) ? new Date(`${t}T00:00:00Z`) : new Date(t);
  return Number.isNaN(+d) ? null : d;
}
export const contentHash = (n: SamNotice): string => createHash("sha256").update(JSON.stringify([n.title, n.type, n.baseType, n.active, n.archiveDate, n.responseDeadline, n.naicsCode, n.classificationCode, n.setAside, n.placeState, n.link])).digest("hex").slice(0, 32);
const NO_SET_ASIDE = new Set(["", "none", "no set aside used"]);

/** Does NOT treat every notice as viable: type, status, deadline, relevance and eligibility each decide. */
export function evaluateNotice(n: SamNotice, p: SamProfile, now: Date, retrievedAt = now.toISOString()): SamOpportunity {
  const kind = noticeKind(n); const reasons: string[] = [];
  let eligibility: SamOpportunity["eligibility"]; let verdict: Verdict;
  const sa = (n.setAside ?? "").trim(); const saDesc = (n.setAsideDescription ?? "").trim();
  if (sa === "" && saDesc !== "" && !NO_SET_ASIDE.has(saDesc.toLowerCase())) { eligibility = "unknown"; reasons.push(`a set-aside is described ("${saDesc.slice(0, 80)}") but no code was returned, so eligibility cannot be confirmed`); }
  else if (NO_SET_ASIDE.has(sa.toLowerCase())) { eligibility = "eligible"; reasons.push("no set-aside restriction stated"); }
  else if (p.declaredSetAsides.some((d) => d.toLowerCase() === sa.toLowerCase())) { eligibility = "eligible"; reasons.push(`set-aside ${sa} matches a status the owner declared`); }
  else { eligibility = "ineligible"; reasons.push(`set-aside ${sa} is not among the owner's declared statuses`); }
  const naicsOk = n.naicsCode !== null && p.naics.some((x) => n.naicsCode!.startsWith(x) || x.startsWith(n.naicsCode!));
  const classOk = n.classificationCode !== null && (p.classification ?? []).includes(n.classificationCode);
  const placeOk = !p.states?.length || (n.placeState !== null && p.states.includes(n.placeState));
  const deadline = parseDeadline(n.responseDeadline); const deadlineOk = deadline !== null && !Number.isNaN(+deadline);
  if (kind === "award") { verdict = "not_an_opportunity"; reasons.push("award notice: the work is already awarded"); }
  else if (kind === "excluded_type" || kind === "unknown_type") { verdict = "not_an_opportunity"; reasons.push(`notice type "${n.type ?? "unknown"}" is not an open bid`); }
  else if (n.active === false) { verdict = "closed"; reasons.push("the notice is marked inactive"); }
  else if (deadlineOk && deadline! < now) { verdict = "expired"; reasons.push("the response deadline has passed"); }
  else if (!naicsOk && !classOk) { verdict = "unrelated"; reasons.push("neither NAICS nor classification matches the profile"); }
  else if (!placeOk) { verdict = "unrelated"; reasons.push("place of performance is outside the service states"); }
  else if (eligibility === "ineligible") verdict = "ineligible";
  else if (eligibility === "unknown") verdict = "eligibility_unconfirmed";
  else if (kind === "early_signal") { verdict = "early_signal"; reasons.push("pre-solicitation or sources-sought: an early signal, not an open bid"); }
  else if (!deadlineOk || (deadline!.getTime() - now.getTime()) / 86_400_000 < (p.minLeadDays ?? 3)) { verdict = "deadline_unknown_or_too_soon"; reasons.push(deadlineOk ? "too little time before the deadline" : "no usable response deadline"); }
  else { verdict = "actionable"; reasons.push("open solicitation, relevant, eligible, with time to respond"); }
  if (naicsOk) reasons.push(`NAICS ${n.naicsCode} matches`);
  return { notice: n, kind, verdict, eligibility, reasons, opportunityType: "procurement_opportunity", buyingIntent: "public_notice_not_verified_intent", evidence: { source: "sam_gov_opportunities", noticeId: n.noticeId, retrievedAt, contentHash: contentHash(n) } };
}

export type NoticeEvent = { noticeId: string; event: "new" | "amended" | "became_inactive" | "no_longer_returned" | "unchanged" };
/** Compares a previous snapshot (noticeId -> hash, active) with a fresh fetch. The API returns only the latest version, so amendments show as a changed hash. */
export function reconcileNotices(prev: ReadonlyMap<string, { hash: string; active: boolean | null }>, fetched: readonly SamNotice[], windowComplete: boolean): NoticeEvent[] {
  const out: NoticeEvent[] = []; const seen = new Set<string>();
  for (const n of fetched) {
    seen.add(n.noticeId); const before = prev.get(n.noticeId); const h = contentHash(n);
    if (!before) out.push({ noticeId: n.noticeId, event: "new" });
    else if (before.active !== false && n.active === false) out.push({ noticeId: n.noticeId, event: "became_inactive" });
    else if (before.hash !== h) out.push({ noticeId: n.noticeId, event: "amended" });
    else out.push({ noticeId: n.noticeId, event: "unchanged" });
  }
  // Only claim "no longer returned" when the whole window was fetched; the API does not say "cancelled", so we do not either.
  if (windowComplete) for (const [id, b] of prev) if (!seen.has(id) && b.active !== false) out.push({ noticeId: id, event: "no_longer_returned" });
  return out;
}

export type HttpFn = (url: string) => Promise<{ status: number; json: unknown }>;
export interface FetchOutcome { status: "disabled" | "succeeded" | "partial" | "failed"; notices: SamNotice[]; pages: number; requests: number; totalRecords: number; problems: string[] }
export interface FetchPlan { postedFrom: Date; postedTo: Date; ptypes?: SamPType[]; naics?: string[]; classification?: string[]; state?: string; setAside?: string; limit?: number }
/**
 * Expands the plan into ONE request per (notice type x NAICS code), pages each with a hard request budget, and de-duplicates by noticeId.
 * Never throws; never leaks the key. A failure mid-way is `partial`. Page 0 returning 404 ("no data found" per docs) is reported as failed with a note, because the docs do
 * not say whether 404 also means a wrong path [U]. A page that repeats the previous page's first notice means offset is NOT a page index: stop, partial.
 */
export async function fetchAllNotices(plan: FetchPlan, apiKey: string | undefined, http: HttpFn, opts: { maxRequests?: number } = {}): Promise<FetchOutcome> {
  const probe = buildSamRequest({ postedFrom: plan.postedFrom, postedTo: plan.postedTo, limit: plan.limit, state: plan.state, setAside: plan.setAside, ptype: plan.ptypes?.[0], naics: plan.naics?.[0], classification: plan.classification?.[0] }, apiKey);
  if (!probe.ok) return { status: "disabled", notices: [], pages: 0, requests: 0, totalRecords: 0, problems: [probe.error] };
  const maxRequests = opts.maxRequests ?? 20; const limit = plan.limit ?? 100; const types = plan.ptypes?.length ? plan.ptypes : DEFAULT_PTYPES;
  const codes: (string | undefined)[] = plan.naics?.length ? plan.naics : [undefined];
  const byId = new Map<string, SamNotice>(); const problems: string[] = []; let requests = 0, pages = 0, total = 0, incomplete = false, anyOk = false;
  const fail = (msg: string) => { problems.push(redactKey(msg, apiKey)); incomplete = true; };
  outer: for (const ptype of types) for (const naics of codes) {
    let prevFirst: string | null = null;
    for (let page = 0; ; page++) {
      if (requests >= maxRequests) { fail(`stopped at the request budget (${maxRequests}); results are incomplete`); break outer; }
      const req = buildSamRequest({ postedFrom: plan.postedFrom, postedTo: plan.postedTo, limit, state: plan.state, setAside: plan.setAside, ptype, naics, classification: plan.classification?.[0], page }, apiKey);
      if (!req.ok) { fail(req.error); break; }
      requests++; let res: { status: number; json: unknown };
      try { res = await http(req.url); } catch (e) { fail(`request failed: ${e instanceof Error ? e.message : String(e)}`); break; }
      if (res.status === 404 && page > 0) break;                         // end of results
      if (res.status !== 200) { fail(`HTTP ${res.status} from the source (${req.redactedUrl})${res.status === 404 ? ": the docs say 404 means no data, but cannot be told apart from a wrong path until validated live" : ""}`); break; }
      const parsed = parseSamResponse(res.json); if (!parsed.ok) { fail(parsed.error); break; }
      anyOk = true; pages++; total += parsed.totalRecords; if (parsed.dropped) problems.push(`${parsed.dropped} malformed notices skipped`);
      const first = parsed.notices[0]?.noticeId ?? null;
      if (page > 0 && first !== null && first === prevFirst) { fail("pagination did not advance: offset may not be a page index; stopped to avoid duplicates"); break; }
      prevFirst = first; for (const n of parsed.notices) byId.set(n.noticeId, n);
      if (parsed.notices.length + parsed.dropped < limit) break;
    }
  }
  const notices = [...byId.values()];
  const status = !anyOk ? "failed" : incomplete || problems.some((p) => p.includes("malformed")) ? "partial" : "succeeded";
  return { status, notices, pages, requests, totalRecords: total, problems };
}
