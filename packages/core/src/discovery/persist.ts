import { createHash } from "node:crypto";
import type { DiscoveryCandidate, ScanResult } from "./types";

/**
 * Persistence of one scan into the existing prospect system plus the discovery tables of proposed migration 0056.
 * Runs on a tenant-scoped transaction supplied by the caller (RLS decides tenant access; nothing here sets or widens it).
 * Rules: idempotent per key; a concurrent identical scan is refused; a discovered business becomes a PROSPECT (no second CRM); an existing prospect is never overwritten;
 * the listing phone is NOT copied onto the prospect (public contact data is not consent); intent is never stored; rejected records keep ids and reasons, not business details;
 * the checkpoint advances only on a succeeded scan; costs are stored only when measured.
 */
export interface SqlDb { query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }> }
export class ScanInProgressError extends Error { constructor() { super("an identical scan is already running"); this.name = "ScanInProgressError"; } }

export interface PersistInput {
  sourceId: string; idempotencyKey: string; strategy: unknown; /** short plain-English snapshot shown on the Radar */ strategySummary?: Record<string, unknown>; reviewedBy: string; scopeKey: string; result: ScanResult; retentionDays: number;
  meta?: { schemaVersion?: string; taxonomyVersion?: string; attribution?: string; bounds?: Record<string, unknown>; downloadBytes?: number; extractMs?: number; scanMs?: number; costUsdMeasured?: number | null; costUsdEstimated?: number | null };
  now?: () => Date;
}
export interface PersistOutcome { scanId: string; replayed: boolean; status: ScanResult["status"]; prospectsCreated: number; prospectsExisting: number; entities: number; rejectionsRecorded: number; newProspectIds: string[]; attributesWritten: number }

export const strategyHash = (strategy: unknown): string => createHash("sha256").update(stable(strategy)).digest("hex");
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
const ATTR_VALUE = /^[a-z0-9_]{1,40}$/;
const STATE = /^[A-Z]{2}$/;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);

export async function persistScan(db: SqlDb, input: PersistInput): Promise<PersistOutcome> {
  const now = (input.now ?? (() => new Date()))(); const r = input.result; const hash = strategyHash(input.strategy); const m = input.meta ?? {};
  const ins = await insertScan(db, input, hash, now);
  if (ins.replayed) return { ...(await existingOutcome(db, ins.scanId)), replayed: true };
  const scanId = ins.scanId; const retention = new Date(now.getTime() + input.retentionDays * 86_400_000);
  let created = 0, existing = 0, entities = 0, rejections = 0, attrs = 0; const newIds: string[] = [];
  const hasAttrs = (await db.query("SELECT to_regclass('public.intelligence_prospect_attributes') IS NOT NULL AS ok")).rows[0]?.ok === true;
  if (r.status !== "failed") for (const c of r.candidates) {
    const pid = await upsertProspect(db, input.sourceId, c, retention);
    if (pid.created) { created++; newIds.push(pid.id); } else existing++;
    await db.query(
      `INSERT INTO discovered_entities (tenant_id, scan_id, prospect_id, provider_entity_id, dedupe_key, decision, name, category, existence_confidence, operating_status, providers, licenses, evidence, retention_until)
       VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, 'accepted', $5, $6, $7, $8, $9, $10, $11::jsonb, $12) ON CONFLICT (tenant_id, scan_id, provider_entity_id) DO NOTHING`,
      [scanId, pid.id, c.evidence[0]?.sourceRecordId ?? c.dedupeKey, c.dedupeKey, c.name.slice(0, 200), (c.category.primary ?? c.category.basic)?.slice(0, 120) ?? null,
        c.evidence[0]?.sourceConfidence ?? null, null, [...new Set(c.evidence.flatMap((e) => e.datasets))].slice(0, 20), [...new Set(c.evidence.map((e) => e.license))],
        JSON.stringify({ evidence: c.evidence.slice(0, 5), distanceMiles: Math.round(c.distanceMiles * 10) / 10, listingPhone: c.phone?.value ?? null, website: c.website, whyThisMatters: c.whyThisMatters, unknowns: c.unknowns }), retention]);
    entities++;
    if (hasAttrs && pid.created) for (const [attribute, value] of Object.entries(c.attributes)) {
      const v = slug(value); if (!["industry", "customer_category"].includes(attribute) || !ATTR_VALUE.test(v)) continue;
      await db.query("INSERT INTO intelligence_prospect_attributes (tenant_id, prospect_id, attribute, value, source, evidence_ref) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, 'public_record', $4)", [pid.id, attribute, v, `overture:${r.release}:${c.evidence[0]?.sourceRecordId ?? "x"}`.replace(/[^A-Za-z0-9:_./-]/g, "_").slice(0, 200)]);
      attrs++;
    }
  }
  for (const x of r.rejected) {
    if (!x.sourceRecordId) continue; // a rejection with no id cannot be traced; it is counted in the scan, not stored
    const res = await db.query(
      `INSERT INTO discovered_entities (tenant_id, scan_id, provider_entity_id, dedupe_key, decision, reject_reason, retention_until)
       VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, 'rejected', $4, $5) ON CONFLICT (tenant_id, scan_id, provider_entity_id) DO NOTHING`, [scanId, x.sourceRecordId.slice(0, 200), `rej:${x.reason}:${x.sourceRecordId}`.slice(0, 300), x.reason, retention]);
    rejections += res.rowCount ?? 0;
  }
  const c = r.counters; const candidates = r.status === "failed" ? 0 : entities;
  await db.query(
    `UPDATE discovery_scans SET status = $2, conditions = $3, dataset_release = $4, schema_version = $5, taxonomy_version = $6, attribution = $7, download_bytes = $8, extract_ms = $9, scan_ms = $10,
       rows_read = $11, rows_rejected = $12, rows_duplicate = $13, unknown_providers = $14, candidates = $15, cost_usd_measured = $16, cost_usd_estimated = $17, finished_at = $18 WHERE id = $1`,
    [scanId, r.status, r.conditions, r.release.slice(0, 60), m.schemaVersion ?? null, m.taxonomyVersion ?? null, m.attribution?.slice(0, 1000) ?? null, m.downloadBytes ?? null, m.extractMs ?? null, m.scanMs ?? null,
      c.rowsRead, c.malformed + c.unlicensed + c.closed + c.outOfArea + c.noCategoryMatch + c.excluded + c.belowConfidence, c.duplicates, Object.keys(r.diagnostics.unlicensedDatasets).length, candidates, m.costUsdMeasured ?? null, m.costUsdEstimated ?? null, now]);
  if (r.status === "succeeded") {
    await db.query(
      `INSERT INTO discovery_checkpoints (tenant_id, source_id, scope_key, dataset_release, last_success_scan_id, last_success_at) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, source_id, scope_key) DO UPDATE SET dataset_release = EXCLUDED.dataset_release, last_success_scan_id = EXCLUDED.last_success_scan_id, last_success_at = EXCLUDED.last_success_at`, [input.sourceId, input.scopeKey, r.release.slice(0, 60), scanId, now]);
  }
  return { scanId, replayed: false, status: r.status, prospectsCreated: created, prospectsExisting: existing, entities, rejectionsRecorded: rejections, newProspectIds: newIds, attributesWritten: attrs };
}

async function insertScan(db: SqlDb, i: PersistInput, hash: string, now: Date): Promise<{ scanId: string; replayed: boolean }> {
  try {
    const res = await db.query(
      `INSERT INTO discovery_scans (tenant_id, source_id, idempotency_key, strategy_hash, reviewed_by, bounds, strategy_summary, started_at) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id`, [i.sourceId, i.idempotencyKey, hash, i.reviewedBy, JSON.stringify(i.meta?.bounds ?? {}), JSON.stringify(i.strategySummary ?? {}), now]);
    if (res.rows[0]) return { scanId: String(res.rows[0].id), replayed: false };
  } catch (e) {
    if ((e as { code?: string; constraint?: string }).code === "23505" && /one_running/.test((e as { constraint?: string }).constraint ?? "")) throw new ScanInProgressError();
    throw e;
  }
  const ex = await db.query("SELECT id FROM discovery_scans WHERE idempotency_key = $1", [i.idempotencyKey]);
  return { scanId: String(ex.rows[0]!.id), replayed: true };
}
async function existingOutcome(db: SqlDb, scanId: string): Promise<Omit<PersistOutcome, "replayed">> {
  const s = (await db.query("SELECT status, candidates FROM discovery_scans WHERE id = $1", [scanId])).rows[0]!;
  const rej = (await db.query("SELECT count(*)::int n FROM discovered_entities WHERE scan_id = $1 AND decision = 'rejected'", [scanId])).rows[0]!;
  return { scanId, status: (s.status as ScanResult["status"]), prospectsCreated: 0, prospectsExisting: 0, entities: Number(s.candidates), rejectionsRecorded: Number(rej.n), newProspectIds: [], attributesWritten: 0 };
}
async function upsertProspect(db: SqlDb, sourceId: string, c: DiscoveryCandidate, retention: Date): Promise<{ id: string; created: boolean }> {
  const res = await db.query(
    `INSERT INTO prospects (tenant_id, source_id, kind, name, address, city, state, postal_code, lat, lon, dedupe_key, retention_until)
     VALUES (current_setting('app.tenant_id')::uuid, $1, 'organization', $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING RETURNING id`,
    [sourceId, c.name.slice(0, 200), c.address.street?.slice(0, 300) ?? null, c.address.locality?.slice(0, 100) ?? null, c.address.region && STATE.test(c.address.region) ? c.address.region : null, c.address.postcode?.slice(0, 20) ?? null, c.lat, c.lon, c.dedupeKey.slice(0, 300), retention]);
  if (res.rows[0]) return { id: String(res.rows[0].id), created: true };
  const ex = await db.query("SELECT id FROM prospects WHERE dedupe_key = $1", [c.dedupeKey.slice(0, 300)]);
  return { id: String(ex.rows[0]!.id), created: false };
}

/** Dedupe keys the owner dismissed; pass as ScanOptions.rejectedKeys so the next scan skips them. */
export async function loadDismissed(db: SqlDb): Promise<Set<string>> {
  const res = await db.query(`SELECT DISTINCT e.dedupe_key FROM discovered_entities e JOIN discovery_outcome_events o ON o.tenant_id = e.tenant_id AND o.entity_id = e.id WHERE o.kind = 'dismissed' AND e.decision = 'accepted'`);
  return new Set(res.rows.map((x) => String(x.dedupe_key)));
}
export type OwnerAction = "saved" | "dismissed" | "monitoring" | "research_requested";
export async function recordOutcome(db: SqlDb, entityId: string, kind: string, actorId: string, extra: { amountCents?: number; note?: string } = {}): Promise<void> {
  await db.query("INSERT INTO discovery_outcome_events (tenant_id, entity_id, kind, actor_id, amount_cents, note) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5)", [entityId, kind, actorId, extra.amountCents ?? null, extra.note?.slice(0, 500) ?? null]);
}
