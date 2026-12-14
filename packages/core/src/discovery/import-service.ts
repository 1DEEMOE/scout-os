import { z } from "zod";
import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { AppError } from "../errors";
import { inOrg, requireRole, STAFF } from "../org/access";
import { MAX_IMPORT_BYTES, validateImport, type ImportReport } from "./import";
import { persistScan, ScanInProgressError, type PersistOutcome, type SqlDb } from "./persist";
import { planDiscovery } from "./plan";
import { strategyToProfile, summarizeStrategy, type AcquisitionStrategy } from "./strategy-engine";

export const IMPORT_RETENTION_DAYS = 365;
export type ImportOutcome = { ok: true; origin: string; report: ImportReport; warnings: string[]; persisted: PersistOutcome } | { ok: false; errors: string[] };

/** DB-level import: validates, ensures the workspace's Overture source row, persists through the same pipeline as every scan. One transaction (the caller's). */
export async function importScan(db: SqlDb, args: { strategy: AcquisitionStrategy; businessName: string; scanResultJson: string; provenanceJson: string; reviewedBy: string }): Promise<ImportOutcome> {
  if (args.scanResultJson.length + args.provenanceJson.length > MAX_IMPORT_BYTES) return { ok: false, errors: ["the files are too large to import"] };
  let scan: unknown, prov: unknown; try { scan = JSON.parse(args.scanResultJson); prov = JSON.parse(args.provenanceJson); } catch { return { ok: false, errors: ["one of the files is not valid JSON"] }; }
  const profile = strategyToProfile(args.strategy, args.businessName); if (!profile.ok) return { ok: false, errors: profile.errors };
  const plan = planDiscovery(profile.profile); if (!plan.ok) return { ok: false, errors: plan.errors };
  const v = validateImport({ scanResult: scan, provenance: prov, plan: plan.plan, strategy: args.strategy, rawBytes: args.scanResultJson.length + args.provenanceJson.length });
  if (!v.ok) return v;
  const found = (await db.query("SELECT id FROM intelligence_sources WHERE kind = 'overture_places' ORDER BY created_at LIMIT 1")).rows[0] as { id: string } | undefined;
  const sourceId = found?.id ?? ((await db.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES (current_setting('app.tenant_id')::uuid, 'overture_places', 'Overture Maps places (owner-run extract)', 'CDLA-Permissive-2.0 and per-provider licences', $1) RETURNING id", [args.reviewedBy])).rows[0] as { id: string }).id;
  const persisted = await persistScan(db, { sourceId, idempotencyKey: v.idempotencyKey, strategy: args.strategy, strategySummary: summarizeStrategy(args.strategy), reviewedBy: args.reviewedBy, scopeKey: "owner-import", result: v.result, retentionDays: IMPORT_RETENTION_DAYS, meta: v.meta });
  return { ok: true, origin: v.origin, report: v.report, warnings: v.warnings, persisted };
}

type User = { actorUserId: string; orgId: string };
const dbOf = (tx: Tx): SqlDb => (tx as unknown as { raw: SqlDb }).raw;
const input = z.object({ strategy: z.unknown(), businessName: z.string().trim().min(1).max(120), scanResultJson: z.string().max(MAX_IMPORT_BYTES), provenanceJson: z.string().max(200_000) });
/** Owner-facing import. STAFF only; audited; never contacts anyone. */
export async function importDiscoveryScan(i: User & { strategy: unknown; businessName: string; scanResultJson: string; provenanceJson: string }): Promise<ImportOutcome> {
  return inOrg(i.orgId, async (tx) => {
    await requireRole(tx, i.orgId, i.actorUserId, STAFF, "scout.import");
    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "scout.import");
    const p = input.safeParse(i); if (!p.success) throw new AppError("VALIDATION", "The import request is not valid");
    let out: ImportOutcome;
    try { out = await importScan(dbOf(tx), { strategy: p.data.strategy as AcquisitionStrategy, businessName: p.data.businessName, scanResultJson: p.data.scanResultJson, provenanceJson: p.data.provenanceJson, reviewedBy: i.actorUserId }); }
    catch (e) { if (e instanceof ScanInProgressError) throw new AppError("CONFLICT", "An import for this strategy is already running"); throw e; }
    await recordAudit(tx, { tenantId: i.orgId, actorType: "user", actorId: i.actorUserId, action: "scout.import", tier: 1, outcome: out.ok ? "success" : "error", metadata: out.ok ? { origin: out.origin, accepted: out.report.accepted, rejected: out.report.rejected, replayed: out.persisted.replayed } : { errors: out.errors.length } });
    return out;
  });
}
