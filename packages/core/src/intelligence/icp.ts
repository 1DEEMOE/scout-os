import { z } from "zod";
import { sha256, stableStringify } from "./config";
import type { IcpInput } from "../lead-engine/intelligence";

/**
 * Ideal Customer Profile (ICP): a validated, versioned, STRUCTURED description of who the business wants. It is industry-independent (categories,
 * industries and property types are free tokens the owner or an industry pack supplies). Fit is computed from EVIDENCE-BACKED prospect attributes only:
 * an attribute that is not on record is "unknown" (null), never a match and never a miss. Nothing is invented.
 *
 * Creation paths:
 *   manual       the owner fills the structured form (always available)
 *   ai_assisted  an injected model proposes a DRAFT from plain English. It is validated against this schema, labeled `ai_assisted`, `draft` and unreviewed;
 *                it can never be used for scoring until a person reviews it, and it is never presented as a live result when no model is configured.
 */
const token = z.string().regex(/^[a-z0-9_]{1,40}$/, "use lowercase letters, digits and underscores");
const list = (max: number) => z.array(token).max(max).default([]);
export const PUBLIC_SIGNAL_KINDS = ["permit", "construction_project", "business_expansion", "new_location", "procurement", "new_registration", "hiring", "announcement", "storm_event", "area_indicator"] as const;
export const SOURCE_TYPES = ["crm_import", "customer_inbound", "public_permits", "public_procurement", "public_registry", "public_weather", "referral"] as const;
export const IcpProfileSchema = z.object({
  version: z.string().regex(/^[A-Za-z0-9:_./-]{1,60}$/),
  customerCategories: list(20), industries: list(30), propertyTypes: list(20), sizeBands: list(10), valueBands: list(10), services: list(30),
  geography: z.object({
    states: z.array(z.string().regex(/^[A-Z]{2}$/)).max(60).default([]),
    counties: z.array(z.object({ state: z.string().regex(/^[A-Z]{2}$/), county: z.string().min(1).max(100) })).max(200).default([]),
    center: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }).nullable().default(null),
    radiusMiles: z.number().positive().max(500).nullable().default(null),
  }).default({ states: [], counties: [], center: null, radiusMiles: null }),
  exclusions: z.object({ customerCategories: list(20), industries: list(30), states: z.array(z.string().regex(/^[A-Z]{2}$/)).max(60).default([]) }).default({ customerCategories: [], industries: [], states: [] }),
  preferredSourceTypes: z.array(z.enum(SOURCE_TYPES)).max(10).default([]),
  opportunitySignals: z.array(z.enum(PUBLIC_SIGNAL_KINDS)).max(10).default([]),
  weights: z.partialRecord(z.enum(["industry", "serviceRelevance", "geography", "businessType", "size", "valuePotential", "historicalSimilarity"]), z.number().min(0).max(100)).default({}),
  origin: z.enum(["manual", "ai_assisted"]),
  status: z.enum(["draft", "reviewed"]),
  reviewedBy: z.string().max(120).nullable().default(null),
}).strict().refine((p) => (p.status === "reviewed") === (p.reviewedBy !== null), { message: "a reviewed profile names its reviewer; a draft has none" });
export type IcpProfile = z.infer<typeof IcpProfileSchema>;
export const icpHash = (p: IcpProfile): string => sha256(`wos-icp\n${stableStringify(p)}`);

export interface ProspectAttrs { state: string | null; county: string | null; lat: number | null; lon: number | null; attributes: Readonly<Record<string, string>> }
const R_MI = 3958.8;
export function distanceMiles(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * R_MI * Math.asin(Math.min(1, Math.sqrt(h)));
}
const known = (a: Readonly<Record<string, string>>, k: string): string | null => (a[k] && /^[a-z0-9_]{1,40}$/.test(a[k]!) ? a[k]! : null);
const match = (v: string | null, wanted: readonly string[]): number | null => (v === null || wanted.length === 0 ? null : wanted.includes(v) ? 1 : 0);
const r2 = (n: number) => Math.round(n * 100) / 100;

/** ICP dimensions in 0..1, or null when unknown. `excludedBy` lists explicit exclusion hits. Pure. */
export function icpDimensions(p: IcpProfile, f: ProspectAttrs): IcpInput {
  const g = p.geography;
  let geography: number | null = null;
  if (f.state !== null && (g.states.length || g.counties.length || g.center)) {
    if (g.center && g.radiusMiles && f.lat !== null && f.lon !== null) {
      const d = distanceMiles(g.center, { lat: f.lat, lon: f.lon });
      geography = d <= g.radiusMiles * 0.5 ? 1 : d <= g.radiusMiles ? 0.75 : 0;
    } else if (g.counties.some((c) => c.state === f.state && f.county !== null && c.county.toLowerCase() === f.county.toLowerCase())) geography = 1;
    else if (g.states.includes(f.state)) geography = 0.6;
    else geography = g.states.length || g.counties.length ? 0 : null;
  }
  const industry = known(f.attributes, "industry"), category = known(f.attributes, "customer_category");
  const dims: IcpInput["dims"] = {
    geography: geography === null ? null : r2(geography),
    industry: match(industry, p.industries), businessType: match(category, p.customerCategories), serviceRelevance: match(known(f.attributes, "property_type"), p.propertyTypes),
    size: match(known(f.attributes, "size_band"), p.sizeBands), valuePotential: match(known(f.attributes, "value_band"), p.valueBands), historicalSimilarity: null,
  };
  const excludedBy: string[] = [];
  if (category && p.exclusions.customerCategories.includes(category)) excludedBy.push(`excluded_category:${category}`);
  if (industry && p.exclusions.industries.includes(industry)) excludedBy.push(`excluded_industry:${industry}`);
  if (f.state && p.exclusions.states.includes(f.state)) excludedBy.push(`excluded_state:${f.state}`);
  return { dims, weights: p.weights as Record<string, number>, excludedBy };
}

export type IcpDraft = { available: false; reason: "ai_not_configured" } | { available: true; ok: false; errors: string[] } | { available: true; ok: true; profile: IcpProfile; label: "ai_assisted_draft_unreviewed" };
/**
 * Plain-English -> structured DRAFT. With no model configured nothing is produced (never a simulated result). A model's output is parsed against
 * the strict schema; the origin is forced to ai_assisted and the status to draft, whatever the model claimed, so it cannot self-approve.
 */
export async function draftIcpFromDescription(description: string, ai: ((prompt: string) => Promise<unknown>) | undefined): Promise<IcpDraft> {
  if (!ai) return { available: false, reason: "ai_not_configured" };
  const text = description.trim();
  if (text.length < 10 || text.length > 2000) return { available: true, ok: false, errors: ["describe your ideal customer in 10 to 2000 characters"] };
  let raw: unknown;
  try { raw = await ai(`Return ONLY JSON for an ideal-customer profile with keys customerCategories, industries, propertyTypes, sizeBands, valueBands, services, geography{states,counties,center,radiusMiles}, exclusions, preferredSourceTypes, opportunitySignals. Use lowercase_tokens. Do not invent facts that the description does not state.\n---\n${text}`); }
  catch { return { available: true, ok: false, errors: ["the assistant could not be reached"] }; }
  const obj = typeof raw === "string" ? (() => { try { return JSON.parse(raw as string); } catch { return null; } })() : raw;
  if (typeof obj !== "object" || obj === null) return { available: true, ok: false, errors: ["the assistant did not return a profile"] };
  const parsed = IcpProfileSchema.safeParse({ ...(obj as object), version: "draft", origin: "ai_assisted", status: "draft", reviewedBy: null, weights: {} });
  if (!parsed.success) return { available: true, ok: false, errors: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "profile"}: ${i.message}`) };
  return { available: true, ok: true, profile: parsed.data, label: "ai_assisted_draft_unreviewed" };
}
/** A profile may drive scoring only when a person has reviewed it. */
export const usableForScoring = (p: IcpProfile): boolean => p.status === "reviewed" && p.reviewedBy !== null;
