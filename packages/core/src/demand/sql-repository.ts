import { DemandIndex, dedupeKey, tsQueryTerms, type IngestInput, type IngestResult, type SearchHit, type SearchQuery } from "./index-store";
import type { DemandSource } from "./results";
import { distanceMiles } from "../intelligence/icp";
import { transition, type LifecycleEvent } from "./verify";
import type { UseMode } from "./sources";
import type { DemandRecord, DemandTier, EvidenceKind, LifecycleState } from "./types";

/**
 * PostgreSQL-backed Demand repository (proposed migration 0060). It is a DemandSource, so the same planner, gates, ranking and honest empty states
 * run over it as over the in-memory index.
 *
 * ONE SET OF RULES. Validation, tiering, source policy, contact stripping, dedupe keys and ids come from the in-memory `DemandIndex.ingest` (the
 * contract 0060 was written against); lifecycle changes come from the same `transition` table the database guard mirrors. This class only moves
 * the result to and from rows, so SQL and memory cannot drift apart. Search normalization is shared (`tsQueryTerms`, the stop-word list), which the
 * 5,000-record parity run showed to be necessary.
 *
 * Tenant isolation: every statement names the tenant explicitly AND runs under the caller's RLS context (`app.tenant_id`), so a wrong tenant id
 * yields nothing rather than another tenant's rows. Suppressed records are never returned by search. Closed records (expired, withdrawn,
 * fulfilled, invalidated) are not retrieved: the SQL path reports no "expired" exclusions, it simply does not offer them.
 *
 * INERT until installed: `installed()` probes `to_regclass`, so adopting nothing changes nothing.
 */
export type Run = (text: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

const COLS = ["id", "tenant_id", "source_id", "source_record_id", "source_policy_version", "synthetic", "evidence_kind", "tier", "issuer_is_individual", "title", "evidence_excerpt", "evidence_url",
  "requested_service", "organization_name", "area_text", "lat", "lon", "published_at", "retrieved_at", "event_at", "expires_at", "retain_until", "source_confidence", "commercial",
  "required_qualifications", "budget_cents", "dedupe_key", "verification", "availability", "compatibility", "communication", "acquisition", "declined", "suppressed"];

const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string | number | Date).toISOString());
export function recordFromRow(r: Record<string, unknown>): DemandRecord {
  return {
    id: String(r.id), tenantId: String(r.tenant_id), sourceId: String(r.source_id), sourceRecordId: String(r.source_record_id), sourcePolicyVersion: String(r.source_policy_version),
    evidenceKind: r.evidence_kind as EvidenceKind, tier: r.tier as DemandTier, title: String(r.title), evidenceExcerpt: String(r.evidence_excerpt ?? ""), evidenceUrl: (r.evidence_url as string | null) ?? null,
    requestedService: String(r.requested_service), organizationName: (r.organization_name as string | null) ?? null, areaText: (r.area_text as string | null) ?? null,
    location: r.lat == null || r.lon == null ? null : { lat: Number(r.lat), lon: Number(r.lon) },
    publishedAt: iso(r.published_at), retrievedAt: iso(r.retrieved_at)!, eventAt: iso(r.event_at), expiresAt: iso(r.expires_at), sourceConfidence: Number(r.source_confidence), retainUntil: iso(r.retain_until)!,
    commercial: Boolean(r.commercial), requiredQualifications: (r.required_qualifications as string[] | null) ?? [], budgetCents: r.budget_cents == null ? null : Number(r.budget_cents),
    state: {
      verification: r.verification as LifecycleState["verification"], availability: r.availability as LifecycleState["availability"], compatibility: r.compatibility as LifecycleState["compatibility"],
      communication: r.communication as LifecycleState["communication"], acquisition: r.acquisition as LifecycleState["acquisition"], declined: Boolean(r.declined), suppressed: Boolean(r.suppressed),
    },
  };
}

const EVENT_NAME: Partial<Record<LifecycleEvent["type"], string>> = {
  begin_verification: "begin_verification", verify: "verified", reject_evidence: "rejected", expire: "expired", withdraw: "withdrawn", fulfill: "fulfilled", invalidate: "invalidated", correct: "corrected",
  set_compatibility: "compatibility_set", grant_communication: "communication_granted", revoke_communication: "communication_revoked", suppress: "suppressed", advance: "advanced", decline: "declined",
};

export class SqlDemandRepository implements DemandSource {
  constructor(private readonly run: Run, private readonly mode: UseMode = "fixture") {}

  async installed(): Promise<boolean> {
    return Boolean((await this.run("SELECT to_regclass('public.demand_records') IS NOT NULL AS ok", [])).rows[0]?.ok);
  }

  /** Validate with the shared contract, then insert. A duplicate (same id, same dedupe key) is reported, never inserted twice. */
  async ingest(i: IngestInput): Promise<IngestResult> {
    const checked = new DemandIndex(this.mode).ingest(i);
    if (!checked.ok) return checked;
    const r = checked.record;
    const params = [r.id, r.tenantId, r.sourceId, r.sourceRecordId, r.sourcePolicyVersion, r.sourceId.startsWith("fixture_"), r.evidenceKind, r.tier, Boolean(i.issuerIsIndividual), r.title, r.evidenceExcerpt, r.evidenceUrl,
      r.requestedService, r.organizationName, r.areaText, r.location?.lat ?? null, r.location?.lon ?? null, r.publishedAt, r.retrievedAt, r.eventAt, r.expiresAt, r.retainUntil, r.sourceConfidence, r.commercial,
      r.requiredQualifications, r.budgetCents, dedupeKey(i), r.state.verification, r.state.availability, r.state.compatibility, r.state.communication, r.state.acquisition, r.state.declined, r.state.suppressed];
    const ph = COLS.map((_, k) => `$${k + 1}`).join(",");
    const ins = await this.run(`INSERT INTO demand_records (${COLS.join(",")}) VALUES (${ph}) ON CONFLICT DO NOTHING RETURNING id`, params);
    if (ins.rows.length === 0) {
      const same = await this.get(r.tenantId, r.id);
      return same ? { ok: true, record: same, action: "unchanged" } : { ok: false, reason: "duplicate of an existing opportunity" };
    }
    await this.run("INSERT INTO demand_events (tenant_id, record_id, event, actor) VALUES ($1,$2,'ingested','system')", [r.tenantId, r.id]);
    const stored = await this.get(r.tenantId, r.id);
    return { ok: true, record: stored ?? r, action: "created" };
  }

  async get(tenantId: string, id: string): Promise<DemandRecord | null> {
    const q = await this.run(`SELECT ${COLS.join(",")} FROM demand_records WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
    return q.rows[0] ? recordFromRow(q.rows[0]) : null;
  }

  async size(tenantId: string): Promise<number> {
    return Number((await this.run("SELECT count(*)::int AS n FROM demand_records WHERE tenant_id = $1", [tenantId])).rows[0]?.n ?? 0);
  }

  /**
   * Candidate retrieval: tenant, open, not suppressed, not expired, tier, per-tier freshness, bounding box then great-circle distance, full-text match
   * on the shared tsquery. Ranking and hard gates are applied afterwards by the same matcher as the in-memory path.
   */
  async search(q: SearchQuery): Promise<SearchHit[]> {
    const terms = tsQueryTerms([...(q.serviceTokens ?? []), ...(q.text ? q.text.split(/\s+/) : [])]);
    const tiers = q.tiers ?? ["A", "B", "C", "D", "E", "F"];
    const fresh = (t: DemandTier) => q.freshnessDays?.[t] ?? null;
    const center = q.center ?? null, radius = q.radiusMiles ?? null;
    if ((center && radius == null) || (!center && radius != null)) return [];
    const dLat = radius != null ? radius / 69 : null;
    const dLon = radius != null && center ? radius / (69 * Math.max(0.01, Math.cos((center.lat * Math.PI) / 180))) : null;
    const sqlText = `
      SELECT ${COLS.map((c) => `r.${c}`).join(",")},
             ${terms ? "ts_rank(r.search_vector, qq.q)" : "1.0"} AS rank,
             ${center ? "demand_distance_miles($4::float8, $5::float8, r.lat, r.lon)" : "NULL::float8"} AS dist
        FROM demand_records r ${terms ? ", (SELECT to_tsquery('english', $3) AS q) qq" : ""}
       WHERE r.tenant_id = $1::uuid AND r.availability = 'open' AND NOT r.suppressed
         AND (r.expires_at IS NULL OR r.expires_at > $2::timestamptz)
         AND r.tier = ANY ($6::text[])
         AND ($7::int IS NULL OR r.tier <> 'A' OR coalesce(r.published_at, r.retrieved_at) >= $2::timestamptz - make_interval(days => $7::int))
         AND ($8::int IS NULL OR r.tier <> 'B' OR coalesce(r.published_at, r.retrieved_at) >= $2::timestamptz - make_interval(days => $8::int))
         AND ($9::int IS NULL OR r.tier <> 'C' OR coalesce(r.published_at, r.retrieved_at) >= $2::timestamptz - make_interval(days => $9::int))
         AND ($10::int IS NULL OR r.tier <> 'D' OR coalesce(r.published_at, r.retrieved_at) >= $2::timestamptz - make_interval(days => $10::int))
         ${center ? "AND r.lat BETWEEN $4::float8 - $11::float8 AND $4::float8 + $11::float8 AND r.lon BETWEEN $5::float8 - $12::float8 AND $5::float8 + $12::float8 AND demand_distance_miles($4::float8, $5::float8, r.lat, r.lon) <= $13::float8" : ""}
         ${terms ? "AND r.search_vector @@ qq.q" : ""}
       ORDER BY rank DESC, r.id
       LIMIT $14`;
    // Positional parameters are fixed; unused ones are bound to NULL so one statement shape serves every query.
    const params: unknown[] = [q.tenantId, q.now, terms || null, center?.lat ?? null, center?.lon ?? null, tiers, fresh("A"), fresh("B"), fresh("C"), fresh("D"), dLat, dLon, radius, Math.min(q.limit ?? 50, 5000)];
    const rows = (await this.run(sqlText.replace(/\$3(?!\d)/g, "$3::text"), params)).rows;
    return rows.map((r) => {
      const record = recordFromRow(r);
      return { record, textScore: Number(r.rank ?? 1), freshness: 0.5, distanceMiles: r.dist == null ? (center && record.location ? distanceMiles(center, record.location) : null) : Number(r.dist) };
    });
  }

  /** Lifecycle change through the shared transition table; the database guard re-checks it. Records the event. */
  async apply(tenantId: string, id: string, event: LifecycleEvent, now: string, actor: string): Promise<{ ok: true; record: DemandRecord } | { ok: false; error: string }> {
    const rec = await this.get(tenantId, id);
    if (!rec) return { ok: false, error: "not found" };
    const t = transition(rec.state, event, { now });
    if (!t.ok) return { ok: false, error: t.error };
    const s = t.state;
    await this.run(`UPDATE demand_records SET verification=$3, availability=$4, compatibility=$5, communication=$6, acquisition=$7, declined=$8, suppressed=$9 WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id, s.verification, s.availability, s.compatibility, s.communication, s.acquisition, s.declined, s.suppressed]);
    const name = EVENT_NAME[event.type];
    if (name) await this.run("INSERT INTO demand_events (tenant_id, record_id, event, actor) VALUES ($1,$2,$3,$4)", [tenantId, id, name, actor.slice(0, 200)]);
    return { ok: true, record: (await this.get(tenantId, id))! };
  }
}
