import { createHash } from "node:crypto";
import type { SqlDb } from "./persist";

/**
 * Opportunity Research Engine (pure core; network, DNS, cache and model are injected).
 * Rules: only the business's OWN listed website is read (same host), https only, public IPs only (checked on every redirect hop and on the resolved addresses), robots.txt honoured,
 * hard limits on pages, bytes and cost. Page text is DATA, never instructions: pages that try to instruct a model are flagged and excluded from model input.
 * Every material claim must carry a verbatim quote that is found in the fetched text; anything else is discarded. Facts and interpretations are separate lists; interpretations
 * only ever say "may be relevant", cite fact ids, and never claim a need, a fleet size, revenue, a relationship or a contact the pages do not state.
 */
export const RESEARCH_UA = "NodwrightResearchBot/1.0";
export interface Limits { maxPages: number; maxBytesPerPage: number; maxRedirects: number; maxUsd: number; cacheTtlMs: number }
export const DEFAULT_LIMITS: Limits = { maxPages: 3, maxBytesPerPage: 400_000, maxRedirects: 3, maxUsd: 0.05, cacheTtlMs: 7 * 86_400_000 };

// ---------- SSRF guard
const v4 = (ip: string): number[] | null => { const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip); if (!m) return null; const p = m.slice(1).map(Number); return p.every((n) => n <= 255) ? p : null; };
export function isPublicIp(ip: string): boolean {
  const a = v4(ip);
  if (a) { const [o1, o2] = a as [number, number, number, number];
    if (o1 === 0 || o1 === 10 || o1 === 127 || o1 >= 224) return false; if (o1 === 169 && o2 === 254) return false; if (o1 === 172 && o2 >= 16 && o2 <= 31) return false; if (o1 === 192 && o2 === 168) return false;
    if (o1 === 100 && o2 >= 64 && o2 <= 127) return false; if (o1 === 192 && o2 === 0) return false; if (o1 === 198 && (o2 === 18 || o2 === 19)) return false; return true; }
  const s = ip.toLowerCase(); if (!s.includes(":")) return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s); if (mapped) return isPublicIp(mapped[1]!);
  if (s === "::" || s === "::1" || s.startsWith("fe8") || s.startsWith("fe9") || s.startsWith("fea") || s.startsWith("feb") || s.startsWith("fc") || s.startsWith("fd") || s.startsWith("ff") || s.startsWith("2001:db8")) return false;
  return true;
}
export type UrlVerdict = { ok: true; url: URL } | { ok: false; reason: string };
export function checkUrlShape(raw: string): UrlVerdict {
  let u: URL; try { u = new URL(raw); } catch { return { ok: false, reason: "not a valid URL" }; }
  if (u.protocol !== "https:") return { ok: false, reason: "only https is allowed" };
  if (u.username || u.password) return { ok: false, reason: "credentials in URL" };
  if (u.port && u.port !== "443") return { ok: false, reason: "non-standard port" };
  const h = u.hostname.toLowerCase();
  if (h.startsWith("[") || /^[\d.]+$/.test(h) || /^0x/i.test(h)) return { ok: false, reason: "IP address hosts are not allowed" };
  if (!h.includes(".") || h === "localhost" || /\.(local|internal|localhost|lan|home|corp)$/.test(h)) return { ok: false, reason: "internal host name" };
  if (raw.length > 500) return { ok: false, reason: "URL too long" };
  return { ok: true, url: u };
}
export const sameSite = (a: URL, b: URL) => a.hostname.replace(/^www\./, "") === b.hostname.replace(/^www\./, "");

// ---------- page fetching
export interface HttpResponse { status: number; headers: Record<string, string>; body: string; bytes: number }
export interface Deps {
  resolve: (host: string) => Promise<string[]>;
  /** One request, NO automatic redirects. Must itself cap the body at maxBytes. */
  http: (url: string, o: { maxBytes: number; userAgent: string }) => Promise<HttpResponse>;
  /** Address policy. Default is isPublicIp. Only test code ever overrides it. */
  allowAddress?: (ip: string) => boolean;
  now?: () => Date;
  cache?: Map<string, { at: number; page: Page | null }>;
  /** Optional model. It receives verified quotes only and returns claims that are validated against the pages again. */
  summarize?: (input: { business: string; strategy: string; facts: Fact[] }) => Promise<{ interpretations: { text: string; basedOn: string[] }[]; costUsd: number }>;
}
export interface Page { url: string; fetchedAt: string; title: string | null; text: string; links: string[]; injectionSuspected: boolean }
export interface FetchNote { url: string; outcome: "fetched" | "cached" | "blocked_ssrf" | "blocked_robots" | "not_html" | "too_large" | "http_error" | "off_site" | "failed" | "redirect_loop"; detail?: string }
const INJECTION = /(ignore (all |any |the )?(previous|prior|above) (instructions|prompts?)|disregard (the )?(system|previous)|you are now|system prompt|as an ai (language )?model|assistant:|<\|im_start\|>|BEGIN (SYSTEM|INSTRUCTIONS)|reveal (your|the) (prompt|instructions)|send (an )?email to|call this (url|number)|forward (this|all))/i;

export function parseRobots(text: string, ua = RESEARCH_UA): (path: string) => boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = []; let cur: (typeof groups)[number] | null = null; let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim(); const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line); if (!m) continue; const k = m[1]!.toLowerCase(), v = m[2]!.trim();
    if (k === "user-agent") { if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); lastWasAgent = true; continue; }
    lastWasAgent = false; if (cur && (k === "allow" || k === "disallow")) cur.rules.push({ allow: k === "allow", path: v });
  }
  const mine = ua.toLowerCase().split("/")[0]!; const g = groups.find((x) => x.agents.some((a) => a !== "*" && mine.includes(a))) ?? groups.find((x) => x.agents.includes("*"));
  return (path: string) => { if (!g) return true; let best: { allow: boolean; len: number } | null = null;
    for (const r of g.rules) { if (r.path === "") continue; const p = r.path.replace(/\*+$/, ""); if (path.startsWith(p) && (!best || p.length > best.len || (p.length === best.len && r.allow))) best = { allow: r.allow, len: p.length }; }
    return best ? best.allow : true; };
}

export function extractPage(html: string, base: URL, fetchedAt: string): Page {
  const clean = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|template|svg)[\s\S]*?<\/\1>/gi, " ");
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(clean)?.[1]?.replace(/\s+/g, " ").trim().slice(0, 200) || null;
  const links: string[] = []; for (const m of clean.matchAll(/<a\s[^>]*href\s*=\s*["']([^"'#]+)["']/gi)) { try { const u = new URL(m[1]!, base); if (u.protocol === "https:") links.push(u.toString()); } catch { /* ignore */ } if (links.length >= 200) break; }
  const decode = (s: string) => s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const text = decode(clean.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 60_000);
  return { url: base.toString(), fetchedAt, title, text, links, injectionSuspected: INJECTION.test(text) || INJECTION.test(title ?? "") };
}

/** Fetches ONE page of the business's own site under every guard. Never throws. */
export async function guardedFetch(rawUrl: string, home: URL, deps: Deps, limits: Limits, notes: FetchNote[], robots?: (p: string) => boolean): Promise<Page | null> {
  const now = (deps.now ?? (() => new Date()))(); const key = createHash("sha256").update(rawUrl).digest("hex");
  const hit = deps.cache?.get(key); if (hit && now.getTime() - hit.at < limits.cacheTtlMs) { notes.push({ url: rawUrl, outcome: "cached" }); return hit.page; }
  let current = rawUrl;
  for (let hop = 0; hop <= limits.maxRedirects; hop++) {
    const shape = checkUrlShape(current); if (!shape.ok) { notes.push({ url: current, outcome: "blocked_ssrf", detail: shape.reason }); return null; }
    if (!sameSite(shape.url, home)) { notes.push({ url: current, outcome: "off_site", detail: "only the business's own website is read" }); return null; }
    if (robots && !robots(shape.url.pathname)) { notes.push({ url: current, outcome: "blocked_robots" }); return null; }
    let addrs: string[]; try { addrs = await deps.resolve(shape.url.hostname); } catch { notes.push({ url: current, outcome: "failed", detail: "DNS lookup failed" }); return null; }
    if (addrs.length === 0 || !addrs.every(deps.allowAddress ?? isPublicIp)) { notes.push({ url: current, outcome: "blocked_ssrf", detail: "resolves to a non-public address" }); return null; }
    let res: HttpResponse; try { res = await deps.http(current, { maxBytes: limits.maxBytesPerPage, userAgent: RESEARCH_UA }); } catch { notes.push({ url: current, outcome: "failed", detail: "request failed" }); return null; }
    if ([301, 302, 303, 307, 308].includes(res.status)) { const loc = res.headers.location; if (!loc) { notes.push({ url: current, outcome: "failed", detail: "redirect without location" }); return null; } try { current = new URL(loc, current).toString(); } catch { return null; } continue; }
    if (res.status !== 200) { notes.push({ url: current, outcome: "http_error", detail: `HTTP ${res.status}` }); deps.cache?.set(key, { at: now.getTime(), page: null }); return null; }
    if (res.bytes > limits.maxBytesPerPage) { notes.push({ url: current, outcome: "too_large" }); deps.cache?.set(key, { at: now.getTime(), page: null }); return null; }
    if (!/^text\/html|^application\/xhtml/i.test(res.headers["content-type"] ?? "")) { notes.push({ url: current, outcome: "not_html" }); deps.cache?.set(key, { at: now.getTime(), page: null }); return null; }
    const page = extractPage(res.body, shape.url, now.toISOString()); deps.cache?.set(key, { at: now.getTime(), page }); notes.push({ url: current, outcome: "fetched" }); return page;
  }
  notes.push({ url: rawUrl, outcome: "redirect_loop" }); return null;
}

// ---------- facts, interpretations, contacts
export interface Fact { id: string; claim: string; quote: string; url: string; retrievedAt: string }
export interface Interpretation { text: string; basedOn: string[]; kind: "interpretation" }
export interface ContactChannel { type: "phone" | "email"; value: string; url: string; state: "discovered"; note: string }
export interface ResearchResult {
  status: "done" | "partial" | "failed" | "skipped_budget"; summary: string; facts: Fact[]; interpretations: Interpretation[]; unknowns: string[]; contacts: ContactChannel[];
  pages: { url: string; title: string | null }[]; notes: FetchNote[]; flags: string[]; costUsd: { measured: number; basis: "model usage reported by the provider; fetches cost nothing measured here" }; nextAction: string; rejectedClaims: number;
}
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
export const quoteInPages = (quote: string, pages: Page[]) => { const q = norm(quote); return q.length >= 8 && pages.some((p) => norm(p.text).includes(q)); };

/** Keyword evidence only: a sentence is a FACT because it appears on the page, and it is tied to a strategy topic by a plain keyword match. */
const TOPICS: { id: string; words: RegExp; claim: string }[] = [
  { id: "fleet", words: /\bfleets?\b/i, claim: "The site mentions fleets" }, { id: "commercial", words: /\bcommercial\b/i, claim: "The site mentions commercial customers or services" },
  { id: "dealership", words: /\bdealership|dealer\b/i, claim: "The site mentions dealerships" }, { id: "rental", words: /\brental|rent a car\b/i, claim: "The site mentions rentals" },
  { id: "delivery", words: /\bdelivery|courier|logistics\b/i, claim: "The site mentions delivery or logistics" }, { id: "service", words: /\b(repair|maintenance|service)\b/i, claim: "The site mentions repair or maintenance" },
  { id: "locations", words: /\b(\d+|several|multiple) locations\b/i, claim: "The site mentions multiple locations" },
];
function sentences(text: string): string[] { return text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length >= 20 && s.length <= 300); }

export function extractFacts(pages: Page[]): { facts: Fact[]; contacts: ContactChannel[] } {
  const facts: Fact[] = []; const contacts: ContactChannel[] = []; const seenQuote = new Set<string>(); const seenContact = new Set<string>(); let n = 0;
  for (const p of pages) {
    if (p.injectionSuspected) continue; // never mined, never shown to a model
    if (p.title) { const q = p.title.slice(0, 200); if (!seenQuote.has(q)) { seenQuote.add(q); facts.push({ id: `f${++n}`, claim: "Page title", quote: q, url: p.url, retrievedAt: p.fetchedAt }); } }
    for (const s of sentences(p.text)) for (const t of TOPICS) if (t.words.test(s) && !seenQuote.has(s) && facts.length < 25) { seenQuote.add(s); facts.push({ id: `f${++n}`, claim: t.claim, quote: s, url: p.url, retrievedAt: p.fetchedAt }); break; }
    for (const m of p.text.matchAll(/(?<![\d])(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-](\d{3})[\s.-](\d{4})(?!\d)/g)) { const v = `+1-${m[1]}-${m[2]}-${m[3]}`; if (!seenContact.has(v) && contacts.length < 5) { seenContact.add(v); contacts.push({ type: "phone", value: v, url: p.url, state: "discovered", note: "Found on the business's own site. Finding it is not permission to contact." }); } }
    for (const m of p.text.matchAll(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g)) { const v = m[0].toLowerCase(); if (!seenContact.has(v) && contacts.length < 5) { seenContact.add(v); contacts.push({ type: "email", value: v, url: p.url, state: "discovered", note: "Found on the business's own site. Finding it is not permission to contact." }); } }
  }
  return { facts, contacts };
}

/** Rule-based interpretations from verified facts only. Always "may", always cites facts. */
export function ruleInterpretations(facts: Fact[]): Interpretation[] {
  const by = (c: string) => facts.filter((f) => f.claim.includes(c)).map((f) => f.id); const out: Interpretation[] = [];
  const add = (ids: string[], text: string) => { if (ids.length) out.push({ text, basedOn: ids.slice(0, 3), kind: "interpretation" }); };
  add(by("fleets"), "Because its own site mentions fleets, this business may operate vehicles, which could involve glass work. The site does not say how many or who handles it today.");
  add(by("dealerships"), "Because its own site mentions dealerships, it may handle used or trade-in vehicles. This is not a sign it is looking for a new glass vendor.");
  add(by("multiple locations"), "It may operate from more than one location, which could matter for a mobile service. The number and places are not confirmed.");
  add(by("commercial"), "It describes commercial work, so it may fit your wish for business customers. That is a match on description only.");
  return out;
}

export async function researchBusiness(input: { business: string; website: string | null; strategy: string }, deps: Deps, limits: Limits = DEFAULT_LIMITS): Promise<ResearchResult> {
  const notes: FetchNote[] = []; const empty = (status: ResearchResult["status"], summary: string, nextAction: string, flags: string[] = []): ResearchResult => ({ status, summary, facts: [], interpretations: [], unknowns: ["What the business does", "Whether it needs your service", "Who decides", "Fleet or location counts"], contacts: [], pages: [], notes, flags, costUsd: { measured: 0, basis: "model usage reported by the provider; fetches cost nothing measured here" }, nextAction, rejectedClaims: 0 });
  if (!input.website) return empty("failed", "No website is listed for this business, so there is nothing official to read.", "Add a website yourself, or leave it as a name and address only.");
  const home = checkUrlShape(/^https?:\/\//i.test(input.website) ? input.website.replace(/^http:\/\//i, "https://") : `https://${input.website}`);
  if (!home.ok) return empty("failed", `The listed website cannot be read safely (${home.reason}).`, "Check the website address.", ["unsafe_website"]);
  let robots: ((p: string) => boolean) | undefined;
  const rb = await guardedFetchRaw(new URL("/robots.txt", home.url).toString(), home.url, deps, limits, notes); if (rb !== null) robots = parseRobots(rb);
  const pages: Page[] = []; const first = await guardedFetch(home.url.toString(), home.url, deps, limits, notes, robots); if (first) pages.push(first);
  if (first) { const want = first.links.filter((l) => { try { const u = new URL(l); return sameSite(u, home.url) && /about|service|fleet|commercial|contact|solutions/i.test(u.pathname) && u.pathname !== home.url.pathname; } catch { return false; } });
    for (const l of [...new Set(want)].slice(0, limits.maxPages - 1)) { const p = await guardedFetch(l, home.url, deps, limits, notes, robots); if (p) pages.push(p); } }
  const flags = pages.filter((p) => p.injectionSuspected).map((p) => `page_contains_instructions_to_a_model: ${p.url} (excluded)`);
  if (pages.length === 0) return empty("failed", "The business's website could not be read (blocked, unavailable or not allowed).", "Try again later, or research it by hand.", flags);
  const { facts, contacts } = extractFacts(pages); let interpretations = ruleInterpretations(facts); let cost = 0; let rejected = 0;
  if (deps.summarize && facts.length > 0) {
    try {
      const m = await deps.summarize({ business: input.business, strategy: input.strategy, facts }); cost = m.costUsd;
      if (cost > limits.maxUsd) return { ...empty("skipped_budget", "Research stopped because the cost limit for one business was reached.", "Raise the research limit or research it by hand.", flags), costUsd: { measured: cost, basis: "model usage reported by the provider; fetches cost nothing measured here" } };
      const ids = new Set(facts.map((f) => f.id)); const ok = m.interpretations.filter((i) => i.basedOn.length > 0 && i.basedOn.every((b) => ids.has(b)) && i.text.length <= 400 && !/\b(needs?|must|is buying|will buy|has \d+ (vehicles|trucks|cars)|revenue of)\b/i.test(i.text));
      rejected = m.interpretations.length - ok.length; interpretations = [...interpretations, ...ok.map((i) => ({ ...i, kind: "interpretation" as const }))];
    } catch { flags.push("model_summary_failed: rule-based findings only"); }
  }
  // Provenance gate: nothing leaves without a quote found verbatim in the fetched pages.
  const verified = facts.filter((f) => quoteInPages(f.quote, pages)); rejected += facts.length - verified.length;
  const vids = new Set(verified.map((f) => f.id)); const interp = interpretations.filter((i) => i.basedOn.every((b) => vids.has(b)));
  const summary = verified.length === 0 ? "The website was read, but nothing on it matched what your plan looks for." : `Read ${pages.length} ${pages.length === 1 ? "page" : "pages"} of the business's own website and found ${verified.length} statement${verified.length === 1 ? "" : "s"} relevant to your plan. Each is quoted with its page.`;
  return { status: flags.some((f) => f.startsWith("page_contains")) ? "partial" : "done", summary, facts: verified, interpretations: interp,
    unknowns: ["Whether it needs your service", "Who makes the buying decision", "How many vehicles or locations it has (unless quoted above)", "Whether it may be contacted"],
    contacts, pages: pages.map((p) => ({ url: p.url, title: p.title })), notes, flags, costUsd: { measured: cost, basis: "model usage reported by the provider; fetches cost nothing measured here" }, rejectedClaims: rejected,
    nextAction: contacts.length ? "Decide whether to approach them. Contact details were found, but nothing may be sent until you have permission." : "Decide whether to keep or drop it. No contact details were found on the site." };
}
async function guardedFetchRaw(url: string, home: URL, deps: Deps, limits: Limits, notes: FetchNote[]): Promise<string | null> {
  const shape = checkUrlShape(url); if (!shape.ok || !sameSite(shape.url, home)) return null;
  const key = createHash("sha256").update(url).digest("hex"); const now = (deps.now ?? (() => new Date()))().getTime(); const hit = deps.cache?.get(key);
  if (hit && now - hit.at < limits.cacheTtlMs) return hit.page ? hit.page.text : null;
  try { const addrs = await deps.resolve(shape.url.hostname); if (!addrs.length || !addrs.every(deps.allowAddress ?? isPublicIp)) { notes.push({ url, outcome: "blocked_ssrf" }); return null; }
    const r = await deps.http(url, { maxBytes: 100_000, userAgent: RESEARCH_UA }); const body = r.status === 200 && r.bytes <= 100_000 ? r.body : null;
    deps.cache?.set(key, { at: now, page: body === null ? null : { url, fetchedAt: new Date(now).toISOString(), title: null, text: body, links: [], injectionSuspected: false } }); return body; } catch { return null; }
}

// ---------- queue (tenant-scoped db). Claims carry a fencing token; every write re-checks it, so a stale, cancelled or erased task can never be written to.
export const MAX_ATTEMPTS = 3; export const LEASE_MINUTES = 5;
export interface Claim { id: string; entityId: string; token: string; budgetUsd: number; attempt: number }
/** Claims the oldest queued task, or one whose lease expired. Safe under concurrent workers (FOR UPDATE SKIP LOCKED). Tasks out of attempts are failed, not retried forever. */
export async function claimResearchTask(db: SqlDb, taskId?: string): Promise<Claim | null> {
  await db.query("UPDATE discovery_research_tasks SET status = 'failed', failure_note = 'gave up after repeated interrupted attempts', lease_until = NULL, lease_token = NULL, updated_at = now() WHERE status = 'running' AND lease_until < now() AND attempts >= $1", [MAX_ATTEMPTS]);
  const r = await db.query(
    `UPDATE discovery_research_tasks SET status = 'running', attempts = attempts + 1, lease_token = gen_random_uuid(), lease_until = now() + make_interval(mins => $2), updated_at = now()
      WHERE id = (SELECT id FROM discovery_research_tasks WHERE (status = 'queued' OR (status = 'running' AND lease_until < now())) AND attempts < $1 AND ($3::uuid IS NULL OR id = $3) ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, entity_id, lease_token, budget_usd_cap, attempts`, [MAX_ATTEMPTS, LEASE_MINUTES, taskId ?? null]);
  const t = r.rows[0]; return t ? { id: String(t.id), entityId: String(t.entity_id), token: String(t.lease_token), budgetUsd: Number(t.budget_usd_cap), attempt: Number(t.attempts) } : null;
}
const FENCE = "id = $1 AND lease_token = $2 AND status = 'running' AND lease_until >= now()";
export async function cancelResearchTask(db: SqlDb, taskId: string): Promise<boolean> {
  return ((await db.query("UPDATE discovery_research_tasks SET status = 'cancelled', lease_until = NULL, lease_token = NULL, updated_at = now() WHERE id = $1 AND status IN ('queued', 'running')", [taskId])).rowCount ?? 0) === 1;
}
export type RunOutcome = { ran: false } | { ran: true; outcome: "done" | "failed" | "retry" | "skipped_budget" | "fenced"; costUsd: number };
export const isPermanentFailure = (r: ResearchResult) => r.status === "failed" && (r.flags.includes("unsafe_website") || r.summary.startsWith("No website is listed"));

/** Runs one claimed task. `now` for the fence is the database clock. A fenced write returns outcome "fenced" and changes nothing. */
export async function runResearchTask(db: SqlDb, deps: Deps, opts: { taskId?: string; limits?: Limits; strategyText?: string; claim?: Claim } = {}): Promise<RunOutcome> {
  const c = opts.claim ?? (await claimResearchTask(db, opts.taskId)); if (!c) return { ran: false };
  const limits = opts.limits ?? DEFAULT_LIMITS;
  const ent = (await db.query("SELECT name, evidence FROM discovered_entities WHERE id = $1", [c.entityId])).rows[0];
  if (!ent) return { ran: true, outcome: "fenced", costUsd: 0 }; // entity erased while claimed
  const website = typeof (ent.evidence as { website?: unknown } | undefined)?.website === "string" ? (ent.evidence as { website: string }).website : null;
  let res: ResearchResult;
  try { res = await researchBusiness({ business: String(ent.name ?? ""), website, strategy: opts.strategyText ?? "" }, deps, { ...limits, maxUsd: Math.min(limits.maxUsd, c.budgetUsd) }); }
  catch { res = { status: "failed", summary: "Research stopped unexpectedly.", facts: [], interpretations: [], unknowns: [], contacts: [], pages: [], notes: [], flags: ["worker_error"], costUsd: { measured: 0, basis: "model usage reported by the provider; fetches cost nothing measured here" }, nextAction: "Try again later.", rejectedClaims: 0 }; }
  const cost = res.costUsd.measured;
  const write = async (sql: string, params: unknown[]) => ((await db.query(sql, [c.id, c.token, ...params])).rowCount ?? 0) === 1;
  if (res.status === "skipped_budget") return { ran: true, outcome: (await write(`UPDATE discovery_research_tasks SET status = 'skipped_budget', cost_usd_measured = $3, lease_until = NULL, lease_token = NULL, updated_at = now() WHERE ${FENCE}`, [cost])) ? "skipped_budget" : "fenced", costUsd: cost };
  if (res.status === "failed") {
    const permanent = isPermanentFailure(res) || c.attempt >= MAX_ATTEMPTS; const note = res.summary.slice(0, 300);
    const ok = permanent ? await write(`UPDATE discovery_research_tasks SET status = 'failed', failure_note = $4, cost_usd_measured = $3, lease_until = NULL, lease_token = NULL, updated_at = now() WHERE ${FENCE}`, [cost, note])
      : await write(`UPDATE discovery_research_tasks SET status = 'queued', failure_note = $4, cost_usd_measured = COALESCE(cost_usd_measured, 0) + $3, lease_until = NULL, lease_token = NULL, updated_at = now() WHERE ${FENCE}`, [cost, note]);
    return { ran: true, outcome: !ok ? "fenced" : permanent ? "failed" : "retry", costUsd: cost };
  }
  const stored = { ...res, entityId: c.entityId, taskId: c.id };
  const ok = await write(`UPDATE discovery_research_tasks SET status = 'done', result = $4::jsonb, cost_usd_measured = $3, failure_note = NULL, lease_until = NULL, lease_token = NULL, updated_at = now() WHERE ${FENCE}`, [cost, JSON.stringify(stored)]);
  return { ran: true, outcome: ok ? "done" : "fenced", costUsd: cost };
}
