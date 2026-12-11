import { LEXICON, type LexiconIndustry } from "./lexicon";
import { SOURCE_REGISTRY, checkSourceUse, getSource, type UseMode } from "./sources";
import { DEMAND_TIERS, MAX_RADIUS_MILES, SEARCH_BUDGET_CEILINGS, type DemandTier, type GeoPoint, type SupplyProfile } from "./types";

export type DemandCategory = "active" | "emerging" | "strategic";
const CATEGORY_TIERS: Record<DemandCategory, readonly DemandTier[]> = { active: ["A", "B"], emerging: ["C"], strategic: ["D"] };

export interface SearchBudget { maxSources: number; maxRequests: number; maxResults: number; maxQueries: number }
export interface PlannedSource { id: string; reason: string }
export interface BlockedSource { id: string; reason: string }

/** A validated, bounded description of what to search. Contains no customer data. */
export interface SearchPlan {
  mode: UseMode;
  originalRequest: string;
  service: { id: string | null; text: string; synonyms: string[] };
  industry: string | null;
  location: { text: string | null; center: GeoPoint | null; radiusMiles: number | null };
  demandCategories: DemandCategory[];
  tiers: DemandTier[];
  /** Freshness window in days per tier; a record older than this (by publication date) is not shown as current. */
  freshnessDays: Partial<Record<DemandTier, number>>;
  queries: string[];
  negativeKeywords: string[];
  sources: PlannedSource[];
  blockedSources: BlockedSource[];
  budget: SearchBudget;
  budgetClamped: boolean;
  eligibility: string[];
  /** Non-fatal notes for the owner (what was understood, what was not). */
  notes: string[];
  /** True only when at least one source is usable in this mode. */
  executable: boolean;
}

const FRESHNESS: Partial<Record<DemandTier, number>> = { A: 14, B: 90, C: 90, D: 365 };
export const DEFAULT_BUDGET: SearchBudget = { maxSources: 4, maxRequests: 60, maxResults: 50, maxQueries: 8 };
const PERSONAL = /\b[\w.+-]+@[\w-]+\.[\w.-]+\b|\b\d{3}[-.\s]?\d{2}[-.\s]?\d{4}\b|\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/;
const unique = <T,>(a: T[]) => [...new Set(a)];
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

function detectCategories(t: string): DemandCategory[] {
  const out: DemandCategory[] = [];
  if (/\b(need|needs|needing|request(?:s|ing|ed)?|looking for|wanted|seeking|rfps?|rfqs?|bids?|contracts?|procurement|quotes?|tenders?|solicitations?)\b/.test(t)) out.push("active");
  if (/\b(new businesses|newly (?:opened|formed|registered)|expansions?|expanding|construction|permits?|storm|hail|opening)\b/.test(t)) out.push("emerging");
  if (/\b(potential (?:customers|clients)|commercial (?:customers|clients|accounts)|referral|partners?|fleets?|dealerships?|ideal customers?|prospects?)\b/.test(t)) out.push("strategic");
  return out;
}

function findService(t: string, profile?: SupplyProfile | null): { id: string | null; text: string; synonyms: string[]; industry: LexiconIndustry | null } {
  if (profile) {
    for (const id of profile.services) {
      const syns = profile.serviceSynonyms[id] ?? [id];
      // Custom services: also accept the phrase without a generic leading adjective ("commercial pressure washing" -> "pressure washing").
      const variants = unique(syns.flatMap((s) => { const l = s.toLowerCase(); const stripped = l.replace(/^(?:commercial|residential|general|local|professional)\s+/, ""); return stripped !== l ? [l, stripped] : [l]; }));
      if (variants.some((s) => t.includes(s))) return { id, text: id.replace(/_/g, " "), synonyms: variants, industry: LEXICON.find((i) => i.id === profile.industry) ?? null };
    }
  }
  let best: { ind: LexiconIndustry; svc: { id: string; label: string; synonyms: string[] }; len: number } | null = null;
  for (const ind of LEXICON) for (const svc of ind.services) for (const syn of svc.synonyms) {
    if (t.includes(syn) && (!best || syn.length > best.len)) best = { ind, svc, len: syn.length };
  }
  if (best) return { id: best.svc.id, text: best.svc.label.toLowerCase(), synonyms: best.svc.synonyms, industry: best.ind };
  // "my services", "what I offer": the request names no specific service, so search every service the confirmed profile offers (never a guess).
  if (profile && profile.services.length && /\b(?:my|our|the)\s+services?\b|\bwhat\s+(?:i|we)\s+(?:offer|do|sell)\b|\bmy\s+(?:business|work)\b/.test(t)) {
    const all = unique(profile.services.flatMap((id) => profile.serviceSynonyms[id] ?? [id.replace(/_/g, " ")]).map((s) => s.toLowerCase()));
    return { id: null, text: profile.services.map((x) => x.replace(/_/g, " ")).join(", "), synonyms: all, industry: LEXICON.find((i) => i.id === profile.industry) ?? null };
  }
  const m = t.match(/\b(?:need|needs|needing|requesting|requests?|looking for|seeking|for|wanted)\s+(?:an?\s+|the\s+)?([a-z][a-z -]{2,40}?)(?:\s+(?:services?|contractors?|near|within|in|around|from|for)\b|[.?!,]|$)/);
  const text = m ? norm(m[1]!) : "";
  return { id: null, text, synonyms: text ? [text] : [], industry: null };
}

function findLocation(raw: string, profile?: SupplyProfile | null): SearchPlan["location"] {
  const miles = raw.toLowerCase().match(/within\s+(\d{1,3})\s*(?:miles?|mi)\b/);
  const radius = miles ? Number(miles[1]) : profile?.radiusMiles ?? null;
  const place = raw.match(/\b(?:near|around|of|in)\s+((?:[A-Z][a-zA-Z.'-]+)(?:\s+[A-Z][a-zA-Z.'-]+){0,3}(?:,\s*[A-Z]{2})?)/)?.[1]?.trim() ?? null;
  const text = place ?? profile?.areaText ?? null;
  const sameAsProfile = !!profile?.areaText && !!text && norm(text) === norm(profile.areaText);
  return { text, center: sameAsProfile || !place ? profile?.center ?? null : null, radiusMiles: radius };
}

/**
 * Natural-language request -> validated search plan. Deterministic; an optional AI proposal can only add synonyms and negative keywords
 * (validateAiProposal). Sources come ONLY from the registry and are filtered by checkSourceUse, so a plan cannot reach a restricted source.
 */
export function planSearch(request: string, opts: { profile?: SupplyProfile | null; mode?: UseMode; budget?: Partial<SearchBudget>; centerFor?: (place: string) => GeoPoint | null } = {}): SearchPlan {
  const mode = opts.mode ?? "fixture";
  const t = norm(request);
  const notes: string[] = [];
  const svc = findService(t, opts.profile);
  let cats = detectCategories(t);
  if (cats.length === 0) { cats = ["active"]; notes.push("Searching for active requests only. Say \"potential customers\" or \"new businesses\" to widen it."); }
  const consumerRequest = /\b(homeowners?|people|individuals?|consumers?|households?|residents?|drivers?)\b/.test(t) && cats.includes("active");
  const location = findLocation(request, opts.profile);
  if (location.text && !location.center && opts.centerFor) location.center = opts.centerFor(location.text);
  if (!location.text) notes.push("No location found; add where to search.");
  if (location.text && !location.center) notes.push(`The map position for "${location.text}" is not confirmed.`);
  if (location.radiusMiles === null) notes.push("No radius given; add one (for example, within 25 miles).");
  if (!svc.text && !svc.id) notes.push("No service was recognized; name the service you want customers for.");

  const tiers = unique(cats.flatMap((c) => [...CATEGORY_TIERS[c]]));
  const budgetIn = { ...DEFAULT_BUDGET, ...opts.budget };
  const budget: SearchBudget = {
    maxSources: Math.max(1, Math.min(budgetIn.maxSources, SEARCH_BUDGET_CEILINGS.maxSources)),
    maxRequests: Math.max(1, Math.min(budgetIn.maxRequests, SEARCH_BUDGET_CEILINGS.maxRequests)),
    maxResults: Math.max(1, Math.min(budgetIn.maxResults, SEARCH_BUDGET_CEILINGS.maxResults)),
    maxQueries: Math.max(1, Math.min(budgetIn.maxQueries, SEARCH_BUDGET_CEILINGS.maxQueries)),
  };
  const budgetClamped = (Object.keys(budget) as Array<keyof SearchBudget>).some((k) => budget[k] !== budgetIn[k]);

  // Sources: registry only, tier-compatible, then policy-checked for the mode.
  const sources: PlannedSource[] = [];
  const blocked: BlockedSource[] = [];
  for (const s of SOURCE_REGISTRY) {
    if (!s.tiers.some((x) => tiers.includes(x))) continue;
    if (mode === "fixture" ? s.kind !== "fixture" : s.kind === "fixture") continue;
    if (consumerRequest && !s.mayContainIndividuals) { blocked.push({ id: s.id, reason: "individual consumer requests are never searched in external sources; only first-party, consent-based requests qualify" }); continue; }
    const use = checkSourceUse(s.id, mode);
    if (use.ok) sources.push({ id: s.id, reason: `${s.label} can supply tier ${s.tiers.filter((x) => tiers.includes(x)).join("/")} evidence` });
    else blocked.push({ id: s.id, reason: use.reason ?? "not usable" });
  }
  if (consumerRequest) notes.push("Requests from individual people can only come from Nodwright's own consent-based request network; public posts by individuals are not searched.");
  const chosen = sources.slice(0, budget.maxSources);
  if (sources.length > chosen.length) for (const s of sources.slice(chosen.length)) blocked.push({ id: s.id, reason: "over the source budget" });

  const demandPhrases = svc.industry?.demandPhrases ?? [];
  const terms = unique([...svc.synonyms, ...(svc.text ? [svc.text] : [])]);
  const queries: string[] = [];
  for (const term of terms) {
    if (cats.includes("active")) { queries.push(`${term} request`, `${term} quote`, `${term} contract`); }
    if (cats.includes("emerging")) queries.push(`${term} new business`, `${term} expansion`);
    if (cats.includes("strategic")) queries.push(`${term} commercial customers`);
  }
  for (const p of demandPhrases) if (terms.some((x) => p.includes(x) || x.includes(p))) queries.push(p);
  const uniqueQueries = unique(queries.map(norm)).slice(0, budget.maxQueries);

  const negative = unique([...(svc.industry?.negative ?? []), ...(opts.profile?.excludedServices ?? [])].map(norm));
  const eligibility = ["service must match the requested service", "location must fall within the radius", "demand must be open and unexpired", "record must not be suppressed", "source policy must allow this use"];
  if (opts.profile?.licenses.length) eligibility.push("mandatory qualifications must be held");
  const plan: SearchPlan = {
    mode, originalRequest: request.slice(0, 500), service: { id: svc.id, text: svc.text, synonyms: terms }, industry: svc.industry?.id ?? opts.profile?.industry ?? null,
    location, demandCategories: cats, tiers, freshnessDays: Object.fromEntries(tiers.map((x) => [x, FRESHNESS[x] ?? 90])) as SearchPlan["freshnessDays"],
    queries: uniqueQueries, negativeKeywords: negative, sources: chosen, blockedSources: blocked, budget, budgetClamped, eligibility, notes, executable: chosen.length > 0,
  };
  if (mode === "live" && !plan.executable) plan.notes.push("No source is approved for live use yet, so this plan cannot run. Fixture mode runs on synthetic data only.");
  return plan;
}

export interface PlanValidation { ok: boolean; errors: string[] }

/** Deterministic validation. Runs on every plan, including any influenced by AI. */
export function validatePlan(plan: SearchPlan): PlanValidation {
  const e: string[] = [];
  const b = plan.budget;
  for (const k of Object.keys(SEARCH_BUDGET_CEILINGS) as Array<keyof SearchBudget>) {
    if (!Number.isInteger(b?.[k]) || b[k] < 1 || b[k] > SEARCH_BUDGET_CEILINGS[k]) e.push(`budget.${k} must be between 1 and ${SEARCH_BUDGET_CEILINGS[k]}`);
  }
  if (plan.location.radiusMiles !== null && (!(plan.location.radiusMiles > 0) || plan.location.radiusMiles > MAX_RADIUS_MILES)) e.push(`radius must be between 1 and ${MAX_RADIUS_MILES} miles`);
  if (plan.sources.length > (b?.maxSources ?? 0)) e.push("more sources than the source budget");
  if (plan.queries.length > (b?.maxQueries ?? 0)) e.push("more queries than the query budget");
  for (const s of plan.sources) {
    const use = checkSourceUse(s.id, plan.mode);
    if (!use.ok) e.push(`source ${s.id} is not usable in ${plan.mode} mode: ${use.reason}`);
    const src = getSource(s.id);
    if (src && !src.tiers.some((x) => plan.tiers.includes(x))) e.push(`source ${s.id} supplies none of the requested tiers`);
  }
  for (const t of plan.tiers) if (!DEMAND_TIERS.includes(t) || t === "E" || t === "F") e.push(`tier ${t} cannot be searched as an opportunity`);
  for (const q of [...plan.queries, ...plan.service.synonyms, ...plan.negativeKeywords, plan.service.text, plan.originalRequest]) if (PERSONAL.test(q)) e.push("a query or request contains personal contact information");
  for (const q of plan.queries) if (q.length > 100) e.push("a query is too long");
  for (const n of plan.negativeKeywords) if (plan.service.synonyms.includes(n)) e.push(`negative keyword "${n}" contradicts the requested service`);
  for (const [t, d] of Object.entries(plan.freshnessDays)) if (!Number.isInteger(d) || (d as number) < 1 || (d as number) > 730) e.push(`freshness for tier ${t} is out of range`);
  return { ok: e.length === 0, errors: e };
}

/**
 * Optional AI refinement. Only three fields are read from the model output, and only as additions:
 * extra synonyms, extra negative keywords, and a narrower set of demand categories. Everything else (sources, budgets, location) is ignored,
 * so AI cannot widen sources or budgets. Malformed input is rejected, not repaired.
 */
export function applyAiProposal(plan: SearchPlan, proposal: unknown): { ok: true; plan: SearchPlan } | { ok: false; error: string } {
  if (typeof proposal !== "object" || proposal === null || Array.isArray(proposal)) return { ok: false, error: "proposal must be an object" };
  const p = proposal as Record<string, unknown>;
  const strs = (v: unknown, max: number): string[] | null => (v === undefined ? [] : Array.isArray(v) && v.length <= max && v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 60) ? (v as string[]).map(norm) : null);
  const syn = strs(p.extraSynonyms, 10), neg = strs(p.extraNegativeKeywords, 10);
  if (syn === null || neg === null) return { ok: false, error: "extraSynonyms and extraNegativeKeywords must be short string lists" };
  let categories = plan.demandCategories;
  if (p.demandCategories !== undefined) {
    if (!Array.isArray(p.demandCategories) || !p.demandCategories.every((c) => c === "active" || c === "emerging" || c === "strategic")) return { ok: false, error: "demandCategories must be active, emerging or strategic" };
    const narrowed = (p.demandCategories as DemandCategory[]).filter((c) => plan.demandCategories.includes(c));
    if (narrowed.length === 0) return { ok: false, error: "demandCategories cannot add categories the request did not ask for" };
    categories = unique(narrowed);
  }
  const next: SearchPlan = {
    ...plan, demandCategories: categories, tiers: unique(categories.flatMap((c) => [...CATEGORY_TIERS[c]])),
    service: { ...plan.service, synonyms: unique([...plan.service.synonyms, ...syn]) }, negativeKeywords: unique([...plan.negativeKeywords, ...neg]),
  };
  next.sources = plan.sources.filter((s) => getSource(s.id)?.tiers.some((x) => next.tiers.includes(x)));
  const v = validatePlan(next);
  return v.ok ? { ok: true, plan: next } : { ok: false, error: v.errors.join("; ") };
}
