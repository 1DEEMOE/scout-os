import { describe, expect, it } from "vitest";
import { parseDeadline, buildSamRequest, redactKey, parseSamResponse, noticeKind, evaluateNotice, reconcileNotices, fetchAllNotices, contentHash, type SamNotice, type SamProfile } from "../src/discovery";

// [M] Fixtures are SYNTHETIC, shaped from a summary of the SAM.gov Opportunities docs. Not recorded real responses [U].
const KEY = "SYNTHETIC-KEY-0123456789";
const NOW = new Date("2026-12-06T12:00:00Z");
const q = { postedFrom: new Date("2026-11-01T00:00:00Z"), postedTo: new Date("2026-12-06T00:00:00Z") };
const raw = (o: Record<string, unknown> = {}) => ({ noticeId: "n1", title: "Glass replacement services", solicitationNumber: "S-1", fullParentPathName: "DEPT.AGENCY", postedDate: "2026-12-01", type: "Combined Synopsis/Solicitation", baseType: "Combined Synopsis/Solicitation", active: "Yes", responseDeadLine: "2026-12-20T17:00:00-05:00", naicsCode: "811122", classificationCode: "J019", typeOfSetAside: "", placeOfPerformance: { state: { code: "GA" }, city: { name: "Atlanta" } }, uiLink: "https://sam.gov/opp/n1", ...o });
const notice = (o: Record<string, unknown> = {}): SamNotice => { const r = parseSamResponse({ totalRecords: 1, opportunitiesData: [raw(o)] }); if (!r.ok) throw new Error(r.error); return r.notices[0]!; };
const P: SamProfile = { naics: ["811122"], states: ["GA"], declaredSetAsides: ["SBA"] };

describe("request building", () => {
  it("disabled without a key; never builds a URL", () => { expect(buildSamRequest(q, undefined)).toMatchObject({ ok: false }); expect(buildSamRequest(q, "")).toMatchObject({ ok: false }); expect(buildSamRequest(q, "short")).toMatchObject({ ok: false }); });
  it("builds the documented parameters and a redacted twin that never contains the key", () => {
    const r = buildSamRequest({ ...q, naics: "811122", state: "GA", limit: 50, page: 2 }, KEY); if (!r.ok) throw new Error(r.error);
    const u = new URL(r.url); expect(u.host).toBe("api.sam.gov"); expect(u.pathname).toBe("/opportunities/v2/search");
    expect(u.searchParams.get("postedFrom")).toBe("11/01/2026"); expect(u.searchParams.get("postedTo")).toBe("12/06/2026"); expect(u.searchParams.get("ptype")).toBe("o"); expect(u.searchParams.get("api_key")).toBe(KEY); // [docs] key is a query parameter; no header option is documented
    expect(u.searchParams.get("ncode")).toBe("811122"); expect(u.searchParams.get("limit")).toBe("50"); expect(u.searchParams.get("offset")).toBe("2");
    expect(r.redactedUrl).not.toContain(KEY); expect(r.redactedUrl).toContain("api_key=REDACTED");
  });
  it("rejects bad input", () => {
    for (const bad of [{ ...q, postedTo: new Date("2025-01-01") }, { postedFrom: new Date("2024-01-01"), postedTo: new Date("2026-01-01") }, { ...q, limit: 5000 }, { ...q, page: -1 }, { ...q, naics: "81;DROP" }, { ...q, state: "Georgia" }, { ...q, ptype: "zz" as never }])
      expect(buildSamRequest(bad, KEY).ok).toBe(false);
  });
  it("redactKey scrubs query strings and bare keys", () => { expect(redactKey(`GET https://x/?api_key=${KEY}&a=1 failed ${KEY}`, KEY)).not.toContain(KEY); });
});

describe("response parsing and classification", () => {
  it("rejects wrong shapes and drops malformed notices without crashing", () => {
    expect(parseSamResponse(null).ok).toBe(false); expect(parseSamResponse({ error: { code: "X" } }).ok).toBe(false); expect(parseSamResponse({ foo: 1 }).ok).toBe(false);
    const r = parseSamResponse({ totalRecords: 3, opportunitiesData: [raw(), { title: "no id" }, 7] }); expect(r.ok && r.notices.length).toBe(1); expect(r.ok && r.dropped).toBe(2);
  });
  it("only https links survive; text is cleaned", () => { expect(notice({ uiLink: "javascript:alert(1)" }).link).toBeNull(); expect(notice().link).toBe("https://sam.gov/opp/n1"); });
  it("notice kinds: award is never an opportunity; presolicitation is an early signal", () => {
    expect(noticeKind({ type: "Award Notice", baseType: "Award Notice" })).toBe("award"); expect(noticeKind({ type: "Presolicitation", baseType: "Presolicitation" })).toBe("early_signal");
    expect(noticeKind({ type: "Sources Sought", baseType: "Sources Sought" })).toBe("early_signal"); expect(noticeKind({ type: "Solicitation", baseType: "Solicitation" })).toBe("open_solicitation");
    expect(noticeKind({ type: "Justification", baseType: "Justification" })).toBe("excluded_type"); expect(noticeKind({ type: "Mystery", baseType: null })).toBe("unknown_type");
  });
});

describe("evaluateNotice distinguishes what the directive requires", () => {
  const v = (o: Record<string, unknown>, p: SamProfile = P) => evaluateNotice(notice(o), p, NOW);
  it("actionable only when open, relevant, in place, eligible, with time", () => { expect(v({}).verdict).toBe("actionable"); });
  it("award, closed, expired, unrelated, wrong place, ineligible, early signal, no deadline, too soon", () => {
    expect(v({ type: "Award Notice", baseType: "Award Notice" }).verdict).toBe("not_an_opportunity");
    expect(v({ active: "No" }).verdict).toBe("closed"); expect(v({ responseDeadLine: "2026-12-01T00:00:00Z" }).verdict).toBe("expired");
    expect(v({ naicsCode: "999999", classificationCode: "Z" }).verdict).toBe("unrelated");
    expect(v({ placeOfPerformance: { state: { code: "TX" } } }).verdict).toBe("unrelated");
    expect(v({ typeOfSetAside: "8A" }).verdict).toBe("ineligible"); expect(v({ typeOfSetAside: "SBA" }).verdict).toBe("actionable");
    expect(v({ type: "Presolicitation", baseType: "Presolicitation" }).verdict).toBe("early_signal");
    expect(v({ responseDeadLine: null }).verdict).toBe("deadline_unknown_or_too_soon"); expect(v({ responseDeadLine: "2026-12-07T00:00:00Z" }).verdict).toBe("deadline_unknown_or_too_soon");
  });
  it("owner declarations drive eligibility, never inference; never claims intent", () => {
    expect(v({ typeOfSetAside: "SBA" }, { ...P, declaredSetAsides: [] }).verdict).toBe("ineligible");
    const o = v({}); expect(o.buyingIntent).toBe("public_notice_not_verified_intent"); expect(o.evidence.noticeId).toBe("n1"); expect(o.evidence.contentHash).toHaveLength(32);
  });
});

describe("amendments, closure and disappearance", () => {
  const a = notice(); const prev = new Map([[a.noticeId, { hash: contentHash(a), active: a.active }], ["gone", { hash: "h", active: true }]]);
  it("detects new, unchanged, amended (hash change), became_inactive", () => {
    expect(reconcileNotices(prev, [a], false)).toEqual([{ noticeId: "n1", event: "unchanged" }]);
    expect(reconcileNotices(prev, [notice({ responseDeadLine: "2026-12-30T00:00:00Z" })], false)[0]!.event).toBe("amended");
    expect(reconcileNotices(prev, [notice({ active: "No" })], false)[0]!.event).toBe("became_inactive");
    expect(reconcileNotices(new Map(), [a], true)[0]!.event).toBe("new");
  });
  it("claims 'no longer returned' only when the whole window was fetched, and never says 'cancelled'", () => {
    expect(reconcileNotices(prev, [a], false).some((e) => e.noticeId === "gone")).toBe(false);
    expect(reconcileNotices(prev, [a], true)).toContainEqual({ noticeId: "gone", event: "no_longer_returned" });
  });
});

describe("fetchAllNotices (one value per request, request budget, honest failures)", () => {
  let uid = 0; const page = (n: number, total: number) => ({ status: 200, json: { totalRecords: total, opportunitiesData: Array.from({ length: n }, () => raw({ noticeId: `n${uid++}` })) } });
  const plan = { ...q, limit: 2, ptypes: ["o" as const] };
  it("disabled without key and makes no HTTP call", async () => { let c = 0; const r = await fetchAllNotices(plan, undefined, async () => { c++; return page(0, 0); }); expect(r.status).toBe("disabled"); expect(c).toBe(0); });
  it("sends exactly one notice type and one NAICS code per request, never a list", async () => {
    const urls: URL[] = []; await fetchAllNotices({ ...plan, ptypes: ["o", "k"], naics: ["811122", "561720"] }, KEY, async (u) => { urls.push(new URL(u)); return page(0, 0); });
    expect(urls.map((u) => `${u.searchParams.get("ptype")}/${u.searchParams.get("ncode")}`)).toEqual(["o/811122", "o/561720", "k/811122", "k/561720"]);
    for (const u of urls) { expect(u.searchParams.get("ptype")).not.toContain(","); expect(u.searchParams.get("ncode")).not.toContain(","); }
  });
  it("paginates, de-duplicates by noticeId, and succeeds", async () => {
    const seen: string[] = []; const r = await fetchAllNotices(plan, KEY, async (u) => { seen.push(new URL(u).searchParams.get("offset")!); return seen.length < 3 ? page(2, 5) : page(1, 5); });
    expect(r).toMatchObject({ status: "succeeded", pages: 3, requests: 3 }); expect(r.notices).toHaveLength(5); expect(seen).toEqual(["0", "1", "2"]);
    const dup = await fetchAllNotices({ ...plan, ptypes: ["o" as const, "k" as const] }, KEY, async () => ({ status: 200, json: { totalRecords: 1, opportunitiesData: [raw({ noticeId: "same" })] } })); expect(dup.notices).toHaveLength(1);
  });
  it("detects pagination that does not advance (offset is not a page index) and stops as partial", async () => {
    const r = await fetchAllNotices(plan, KEY, async () => ({ status: 200, json: { totalRecords: 9, opportunitiesData: [raw({ noticeId: "a" }), raw({ noticeId: "b" })] } }));
    expect(r.status).toBe("partial"); expect(r.requests).toBe(2); expect(r.problems.join()).toContain("did not advance");
  });
  it("404 on the first page is failed with an honest note; 404 on a later page is the end of results", async () => {
    const first = await fetchAllNotices(plan, KEY, async () => ({ status: 404, json: {} })); expect(first.status).toBe("failed"); expect(first.problems.join()).toContain("wrong path");
    let n = 0; const later = await fetchAllNotices(plan, KEY, async () => (n++ === 0 ? page(2, 9) : { status: 404, json: {} })); expect(later.status).toBe("succeeded"); expect(later.notices).toHaveLength(2);
  });
  it("a mid-way failure is partial, a first failure is failed; the key never appears anywhere in the outcome", async () => {
    let n = 0; const mid = await fetchAllNotices(plan, KEY, async () => { if (n++ === 0) return page(2, 9); throw new Error(`boom api_key=${KEY}`); }); expect(mid.status).toBe("partial"); expect(JSON.stringify(mid)).not.toContain(KEY);
    for (const status of [400, 401, 403, 429, 500]) { const f = await fetchAllNotices(plan, KEY, async () => ({ status, json: { message: `An invalid api_key was supplied ${KEY}` } })); expect(f.status).toBe("failed"); expect(JSON.stringify(f)).not.toContain(KEY); }
    expect((await fetchAllNotices(plan, KEY, async () => ({ status: 200, json: { weird: true } }))).status).toBe("failed");
  });
  it("stops at the request budget and says results are incomplete", async () => { const r = await fetchAllNotices({ ...plan, limit: 1 }, KEY, async () => page(1, 1000), { maxRequests: 3 }); expect(r.status).toBe("partial"); expect(r.requests).toBe(3); expect(r.problems.join()).toContain("request budget"); });
});

describe("documented fields the first version ignored", () => {
  it("reads set-aside from typeOfSetAside or setAsideCode; a description with no code is eligibility_unconfirmed, never guessed", () => {
    expect(notice({ typeOfSetAside: undefined, setAsideCode: "SBA" }).setAside).toBe("SBA");
    const d = evaluateNotice(notice({ typeOfSetAside: undefined, setAsideCode: undefined, typeOfSetAsideDescription: "Total Small Business Set-Aside (FAR 19.5)" }), P, NOW);
    expect(d.eligibility).toBe("unknown"); expect(d.verdict).toBe("eligibility_unconfirmed");
    expect(evaluateNotice(notice({ typeOfSetAsideDescription: "No set aside used" }), P, NOW).verdict).toBe("actionable");
  });
  it("date-only deadlines are read conservatively (start of day UTC); unparseable is unknown", () => {
    expect(parseDeadline("2026-12-20")?.toISOString()).toBe("2026-12-20T00:00:00.000Z"); expect(parseDeadline("garbage")).toBeNull(); expect(parseDeadline(null)).toBeNull();
    expect(evaluateNotice(notice({ responseDeadLine: "2026-12-06" }), P, NOW).verdict).toBe("expired"); // no more time than the notice may allow
  });
});
