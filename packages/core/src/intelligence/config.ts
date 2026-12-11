import { createHash } from "node:crypto";

/**
 * Versioned, validated scoring configuration for the canonical evaluation contract. Industry packs may supply their own
 * (weights, thresholds, decay); nothing here names an industry. Defaults preserve the accepted behaviour of
 * lead-engine/intelligence.ts: weights 40/45/15, the same freshness curve, thresholds, public cap and minimum fit.
 * All tables are finite (JSON-stable) so the configuration hashes identically everywhere.
 */
export const SCORING_MODEL_VERSION = "intel.model.v1";
export interface ScoringConfig {
  id: string;
  weights: { icp: number; intent: number; contactability: number };
  /** Freshness tiers by effective age in days (age / kind durability). Last tier must be open-ended in effect (maxDays huge). */
  decay: readonly { maxDays: number; factor: number }[];
  thresholds: { hotIcp: number; hotIntent: number; warmIcp: number; warmIntent: number };
  /** Public-record intent is a need indicator, never proof: it can never exceed this on its own. */
  publicIntentCap: number;
  /** Many weak unverified first-party events can never add up to more than this (repeated low-quality events do not accumulate). */
  unverifiedIntentCap: number;
  /** Reliability multiplier for first-party evidence that is unverified, or verified but whose time is not provider-authoritative. */
  unverifiedReliability: number;
  minIcp: number;
  /** A verified request older than this can no longer make a lead Hot. */
  hotMaxAgeDays: number;
  firstPartyExpiryDays: number;
  publicExpiryDays: number;
}
export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  id: "intel.config.v1",
  weights: { icp: 0.4, intent: 0.45, contactability: 0.15 },
  decay: [{ maxDays: 1, factor: 1 }, { maxDays: 3, factor: 0.85 }, { maxDays: 7, factor: 0.65 }, { maxDays: 30, factor: 0.35 }, { maxDays: 1_000_000, factor: 0.08 }],
  thresholds: { hotIcp: 60, hotIntent: 60, warmIcp: 45, warmIntent: 25 },
  publicIntentCap: 45,
  unverifiedIntentCap: 40,
  unverifiedReliability: 0.4,
  minIcp: 20,
  hotMaxAgeDays: 7,
  firstPartyExpiryDays: 180,
  publicExpiryDays: 540,
};

export class ConfigError extends Error {}
export function validateConfig(c: ScoringConfig): ScoringConfig {
  const bad = (m: string): never => { throw new ConfigError(`invalid scoring configuration: ${m}`); };
  if (!/^[A-Za-z0-9:_./-]{1,100}$/.test(c.id)) bad("id");
  const w = Object.values(c.weights);
  if (w.some((n) => !Number.isFinite(n) || n < 0) || w.reduce((a, b) => a + b, 0) <= 0) bad("weights must be non-negative and sum to more than 0");
  if (!c.decay.length) bad("decay needs at least one tier");
  let prev = 0;
  for (const t of c.decay) { if (!Number.isFinite(t.maxDays) || t.maxDays <= prev || t.factor < 0 || t.factor > 1) bad("decay tiers must be increasing with factors in [0,1]"); prev = t.maxDays; }
  const t = c.thresholds;
  if ([t.hotIcp, t.hotIntent, t.warmIcp, t.warmIntent].some((n) => !(n >= 0 && n <= 100)) || t.hotIcp < t.warmIcp || t.hotIntent < t.warmIntent) bad("thresholds");
  for (const [k, v] of Object.entries({ publicIntentCap: c.publicIntentCap, unverifiedIntentCap: c.unverifiedIntentCap, minIcp: c.minIcp })) if (!(v >= 0 && v <= 100)) bad(k);
  if (!(c.unverifiedReliability >= 0 && c.unverifiedReliability <= 1)) bad("unverifiedReliability");
  for (const [k, v] of Object.entries({ hotMaxAgeDays: c.hotMaxAgeDays, firstPartyExpiryDays: c.firstPartyExpiryDays, publicExpiryDays: c.publicExpiryDays })) if (!Number.isFinite(v) || v < 1 || v > 3650) bad(k);
  return c;
}

/** Stable JSON: sorted keys, finite numbers only. */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") { if (!Number.isFinite(v)) throw new ConfigError("non-finite number"); return JSON.stringify(v); }
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
  throw new ConfigError("unsupported value");
}
export const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");
export const configHash = (c: ScoringConfig): string => sha256(`wos-score-cfg\n${stableStringify(c)}`);
