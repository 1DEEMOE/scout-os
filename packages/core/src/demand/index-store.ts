import { createHash } from "node:crypto";
import { distanceMiles } from "../intelligence/icp";
import { getSource, checkSourceUse, type UseMode } from "./sources";
import { classifyTier } from "./taxonomy";
import { initialState, sweepExpiry, transition, type LifecycleEvent } from "./verify";
import type { DemandRecord, DemandTier, EvidenceKind, GeoPoint, LifecycleState } from "./types";

/**
 * Demand index. This in-memory implementation defines the contract that proposed migration 0060 (PostgreSQL full-text) must meet,
 * and is what the synthetic proofs and tests run on. Tokenization approximates PostgreSQL's english configuration (lowercase, stop words,
 * simple suffix stripping); real ranking in SQL uses ts_rank, so latency and scores here are fixture measurements only.
 */
export interface IngestInput {
  tenantId: string; sourceId: string; sourceRecordId: string; evidenceKind: EvidenceKind; issuerIsIndividual?: boolean;
  title: string; evidenceExcerpt?: string; evidenceUrl?: string | null; requestedService: string; organizationName?: string | null;
  areaText?: string | null; location?: GeoPoint | null; publishedAt?: string | null; eventAt?: string | null; expiresAt?: string | null; retrievedAt: string;
  commercial: boolean; requiredQualifications?: string[]; budgetCents?: number | null;
}
export type IngestResult =
  | { ok: true; record: DemandRecord; action: "created" | "unchanged" | "corrected" }
  | { ok: false; reason: string; duplicateOf?: string };

const STOP = new Set(["a", "an", "and", "the", "for", "of", "to", "in", "on", "at", "or", "is", "are", "we", "our", "need", "needs", "needed", "with", "from", "by", "services", "service"]);
/**
 * Words the index ignores. The SQL search MUST drop the same words from its tsquery: the 5,000-record parity run returned 203 SQL hits
 * against 169 in memory until "services" (a stop word here, a real term to PostgreSQL) was removed from the query; then it matched exactly.
 */
export const STOP_WORDS: ReadonlySet<string> = STOP;
/** Terms safe to hand to to_tsquery: stop words dropped, characters sanitized, joined with OR. Empty when nothing searchable remains. */
export function tsQueryTerms(words: string[]): string {
  return [...new Set(words.map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, "")).filter((w) => w.length > 1 && !STOP.has(w)))].join(" | ");
}
export function tokens(text: string): string[] {
  return text.toLowerCase().replace(/\ba\/c\b/g, "ac").replace(/[^a-z0-9\s-]/g, " ").split(/[\s-]+/).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/(?:ing|ed|es|s)$/, ""));
}
/** Optimal-string-alignment distance (insert, delete, substitute, adjacent transposition each cost 1). */
export function osa(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
  }
  return d[a.length]![b.length]!;
}
/** Misspelling tolerance: one edit for words of 7+ letters, two for 11+. Short words must match exactly so "roof" never becomes "proof". */
export const fuzzyEq = (a: string, b: string): boolean => { if (a === b) return true; const m = Math.min(a.length, b.length); if (m < 7 || a[0] !== b[0]) return false; return osa(a, b) <= (m >= 11 ? 2 : 1); };
/** Rewrite tokens that are near-misses of a known vocabulary word to that word, so downstream exact logic (including the generic-word guard) still applies. */
export function canonicalize(toks: string[], vocab: Iterable<string>): string[] {
  const v = [...vocab]; return toks.map((t) => (v.includes(t) ? t : v.find((w) => fuzzyEq(t, w)) ?? t));
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

/** Content that must never enter the index. Contact details are stripped from excerpts; taxpayer and financial identifiers reject the record. */
const TAXPAYER = /\b\d{3}-\d{2}-\d{4}\b|social security number|\bitin\b|\bw-?2\b|\b1099\b|adjusted gross income|routing number|bank account number|\btaxpayer id/i;
const CONTACT = /\b[\w.+-]+@[\w-]+\.[\w.-]+\b|\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g;
export const containsTaxpayerData = (...texts: Array<string | null | undefined>): boolean => texts.some((t) => !!t && TAXPAYER.test(t));
export const stripContacts = (t: string): string => t.replace(CONTACT, "[contact removed]");

export function dedupeKey(i: Pick<IngestInput, "organizationName" | "requestedService" | "publishedAt" | "areaText" | "title">): string {
  return hash([norm(i.organizationName) || norm(i.title), tokens(i.requestedService).sort().join(" "), day(i.publishedAt ?? null), norm(i.areaText)].join("|"));
}

/** Fingerprint of the notice text itself (date excluded; same organization required). Short or boilerplate excerpts produce no key. */
export function contentKey(i: Pick<IngestInput, "evidenceExcerpt" | "requestedService" | "organizationName">): string | null {
  const t = norm(i.evidenceExcerpt); const org = norm(i.organizationName);
  // Needs a named organization: identical boilerplate from different organizations is NOT a copy.
  return t.length >= 50 && org ? hash(`${org}|${t}|${tokens(i.requestedService).sort().join(" ")}`) : null;
}

export interface SearchQuery {
  tenantId: string; now: string; text?: string; serviceTokens?: string[]; tiers?: DemandTier[];
  center?: GeoPoint | null; radiusMiles?: number | null; freshnessDays?: Partial<Record<DemandTier, number>>; minSourceConfidence?: number;
  /** Include closed (expired, withdrawn, fulfilled, invalidated) records, for audit views. Suppressed records are never returned. */
  includeClosed?: boolean; limit?: number;
}
export interface SearchHit { record: DemandRecord; textScore: number; freshness: number; distanceMiles: number | null }

export class DemandIndex {
  private rows = new Map<string, DemandRecord>();
  private keys = new Map<string, string>(); // tenant|dedupeKey -> id
  private suppressedOrgs = new Map<string, Set<string>>(); // tenant -> normalized org names (durable exclusion)
  constructor(private readonly mode: UseMode = "fixture") {}

  static recordId(tenantId: string, sourceId: string, sourceRecordId: string): string { return "dm_" + hash(`${tenantId}|${sourceId}|${sourceRecordId}`).slice(0, 24); }

  ingest(i: IngestInput): IngestResult {
    const src = getSource(i.sourceId);
    if (!src) return { ok: false, reason: `unknown source "${i.sourceId}"` };
    const use = checkSourceUse(i.sourceId, this.mode);
    if (!use.ok) return { ok: false, reason: use.reason ?? "source not usable" };
    if (!src.allowsStorage) return { ok: false, reason: `${src.label} does not permit storage` };
    const tier = classifyTier({ sourceId: i.sourceId, evidenceKind: i.evidenceKind, issuerIsIndividual: i.issuerIsIndividual });
    if (!tier.ok) return { ok: false, reason: tier.reason };
    if (containsTaxpayerData(i.title, i.evidenceExcerpt, i.requestedService, i.organizationName)) return { ok: false, reason: "record contains taxpayer or financial identifiers and is rejected" };
    if (!i.title.trim() || i.title.length > 200) return { ok: false, reason: "title must be 1-200 characters" };
    if (!i.requestedService.trim() || i.requestedService.length > 120) return { ok: false, reason: "requestedService must be 1-120 characters" };
    if (i.publishedAt && Number.isNaN(Date.parse(i.publishedAt))) return { ok: false, reason: "publishedAt is not a valid date" };
    if (i.expiresAt && Number.isNaN(Date.parse(i.expiresAt))) return { ok: false, reason: "expiresAt is not a valid date" };
    if (i.location && (Math.abs(i.location.lat) > 90 || Math.abs(i.location.lon) > 180)) return { ok: false, reason: "location out of range" };
    if (src.kind !== "first_party" && src.id !== "fixture_first_party" && i.organizationName === null && tier.tier !== "E") return { ok: false, reason: "external records must identify an organization" };

    const id = DemandIndex.recordId(i.tenantId, i.sourceId, i.sourceRecordId);
    const excerpt = src.allowsExcerpt ? stripContacts((i.evidenceExcerpt ?? "").slice(0, 2000)) : "";
    const retainFrom = Date.parse(i.publishedAt ?? i.retrievedAt);
    const retainUntil = new Date(retainFrom + src.retentionDays * 86_400_000).toISOString();
    const base: DemandRecord = {
      id, tenantId: i.tenantId, sourceId: i.sourceId, sourceRecordId: i.sourceRecordId, sourcePolicyVersion: src.policyVersion, evidenceKind: i.evidenceKind, tier: tier.tier,
      title: stripContacts(i.title), evidenceExcerpt: excerpt, evidenceUrl: i.evidenceUrl ?? null, requestedService: i.requestedService, organizationName: i.organizationName ?? null,
      areaText: i.areaText ?? null, location: i.location ?? null, publishedAt: i.publishedAt ?? null, retrievedAt: i.retrievedAt, eventAt: i.eventAt ?? null, expiresAt: i.expiresAt ?? null,
      sourceConfidence: src.confidence, retainUntil, commercial: i.commercial, requiredQualifications: i.requiredQualifications ?? [], budgetCents: i.budgetCents ?? null, state: initialState(),
    };
    if (base.organizationName && this.suppressedOrgs.get(i.tenantId)?.has(norm(base.organizationName))) base.state = { ...base.state, suppressed: true, communication: "not_permitted" };

    const existing = this.rows.get(id);
    if (existing) {
      const facts = (r: DemandRecord) => JSON.stringify([r.title, r.evidenceExcerpt, r.requestedService, r.expiresAt, r.location, r.areaText, r.requiredQualifications, r.budgetCents]);
      if (facts(existing) === facts(base)) return { ok: true, record: existing, action: "unchanged" };
      const t = transition(existing.state, { type: "correct", newExpiresAt: base.expiresAt, reinstated: false }, { now: i.retrievedAt });
      // A correction that cannot reopen a dead record still updates the stored facts but leaves availability as it was.
      const state = t.ok ? t.state : { ...existing.state, verification: existing.state.availability === "open" ? "pending" as const : existing.state.verification };
      const updated: DemandRecord = { ...base, state: { ...state, suppressed: existing.state.suppressed || base.state.suppressed } };
      this.rows.set(id, updated);
      return { ok: true, record: updated, action: "corrected" };
    }
    const dk = `${i.tenantId}|${dedupeKey(i)}`;
    const dup = this.keys.get(dk);
    if (dup) return { ok: false, reason: "duplicate of an existing opportunity", duplicateOf: dup };
    // Syndicated copies: the same notice text for the same service, republished by another aggregator or under another organization label.
    const ck = contentKey(i);
    if (ck) { const cdup = this.keys.get(`${i.tenantId}|c|${ck}`); if (cdup) return { ok: false, reason: "duplicate of an existing opportunity (same notice text)", duplicateOf: cdup }; }
    this.keys.set(dk, id);
    if (ck) this.keys.set(`${i.tenantId}|c|${ck}`, id);
    this.rows.set(id, base);
    return { ok: true, record: base, action: "created" };
  }

  get(tenantId: string, id: string): DemandRecord | undefined { const r = this.rows.get(id); return r && r.tenantId === tenantId ? r : undefined; }

  apply(tenantId: string, id: string, ev: LifecycleEvent, now: string): { ok: true; state: LifecycleState } | { ok: false; error: string } {
    const r = this.get(tenantId, id);
    if (!r) return { ok: false, error: "not found" };
    const t = transition(r.state, ev, { now, expiresAt: r.expiresAt });
    if (!t.ok) return t;
    this.rows.set(id, { ...r, state: t.state });
    if (ev.type === "suppress" && r.organizationName) {
      const set = this.suppressedOrgs.get(tenantId) ?? new Set<string>();
      set.add(norm(r.organizationName)); this.suppressedOrgs.set(tenantId, set);
    }
    return { ok: true, state: t.state };
  }

  /** Withdrawal or retraction announced by the source. */
  withdraw(tenantId: string, sourceId: string, sourceRecordId: string, now: string) { return this.apply(tenantId, DemandIndex.recordId(tenantId, sourceId, sourceRecordId), { type: "withdraw" }, now); }

  /** Deletes records past their source retention deadline. Suppression of an organization persists (durable exclusion). */
  purgeRetention(now: string): number {
    let n = 0;
    for (const [id, r] of this.rows) if (Date.parse(r.retainUntil) <= Date.parse(now)) { this.rows.delete(id); for (const [k, v] of this.keys) if (v === id) this.keys.delete(k); n++; }
    return n;
  }

  /** Erase everything for one tenant. */
  eraseTenant(tenantId: string): number {
    let n = 0;
    for (const [id, r] of this.rows) if (r.tenantId === tenantId) { this.rows.delete(id); n++; }
    for (const k of [...this.keys.keys()]) if (k.startsWith(`${tenantId}|`)) this.keys.delete(k);
    this.suppressedOrgs.delete(tenantId);
    return n;
  }

  size(tenantId?: string): number { return tenantId ? [...this.rows.values()].filter((r) => r.tenantId === tenantId).length : this.rows.size; }

  search(q: SearchQuery): SearchHit[] {
    const want = new Set([...(q.serviceTokens ?? []).flatMap((x) => tokens(x)), ...tokens(q.text ?? "")]);
    const out: SearchHit[] = [];
    for (const raw of this.rows.values()) {
      if (raw.tenantId !== q.tenantId) continue;
      const state = sweepExpiry(raw, q.now);
      const r = state === raw.state ? raw : { ...raw, state };
      if (r.state.suppressed) continue; // suppression can never be bypassed by a query
      if (!q.includeClosed && r.state.availability !== "open") continue;
      if (q.tiers && !q.tiers.includes(r.tier)) continue;
      if ((q.minSourceConfidence ?? 0) > r.sourceConfidence) continue;
      const window = q.freshnessDays?.[r.tier];
      const pub = r.publishedAt ?? r.retrievedAt;
      const ageDays = (Date.parse(q.now) - Date.parse(pub)) / 86_400_000;
      if (window !== undefined && ageDays > window) continue;
      let dist: number | null = null;
      if (q.center && q.radiusMiles != null) {
        if (!r.location) continue; // unknown location cannot satisfy a radius filter
        dist = distanceMiles(q.center, r.location);
        if (dist > q.radiusMiles) continue;
      }
      let textScore = 1;
      if (want.size > 0) {
        const doc = new Set(canonicalize(tokens(`${r.requestedService} ${r.title} ${r.evidenceExcerpt}`), want));
        const svc = new Set(canonicalize(tokens(r.requestedService), want));
        let hit = 0, svcHit = 0;
        for (const w of want) { if (doc.has(w)) hit++; if (svc.has(w)) svcHit++; }
        if (hit === 0) continue;
        textScore = (hit / want.size) * 0.6 + (svcHit / Math.max(1, want.size)) * 0.4;
      }
      const freshness = window ? Math.max(0, 1 - ageDays / window) : 0.5;
      out.push({ record: r, textScore, freshness, distanceMiles: dist });
    }
    out.sort((a, b) => b.textScore * 0.5 + b.freshness * 0.2 + b.record.sourceConfidence / 500 - (a.textScore * 0.5 + a.freshness * 0.2 + a.record.sourceConfidence / 500) || a.record.id.localeCompare(b.record.id));
    return out.slice(0, q.limit ?? 50);
  }
}
