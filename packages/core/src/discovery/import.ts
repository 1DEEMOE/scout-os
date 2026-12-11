import { createHash } from "node:crypto";
import { z } from "zod";
import { distanceMiles } from "../intelligence/icp";
import { RELEASE_ID } from "./extract";
import type { DiscoveryPlan } from "./plan";
import { strategyHash, type PersistInput } from "./persist";
import type { DiscoveryCandidate, RejectedRecord, ScanResult } from "./types";

/**
 * Owner-run extract import. The owner runs discovery-run on their own machine and uploads scan-result.json + provenance.json.
 * Nothing in the files is trusted: both are schema-validated, every candidate is re-checked against the REVIEWED strategy's territory, categories and licences,
 * and anything that fails is dropped with a reason (never silently). A file cannot set buying intent, contact consent, prospect ids or tenant ids.
 * Whether the data is genuine cannot be proven from a file: the import records origin, tool, input hash and a synthetic flag, and the Radar shows them.
 */
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024; export const MAX_IMPORT_CANDIDATES = 5000;
const OK_LICENSES = ["CDLA-Permissive-2.0", "Apache-2.0", "CC0-1.0"] as const;
const SAFE = /^[a-z0-9_]{1,40}$/; const KEY = /^[A-Za-z0-9:_./-]{8,160}$/;
const evidence = z.object({ license: z.enum(OK_LICENSES), release: z.string().regex(RELEASE_ID), datasets: z.array(z.string().max(80)).max(10), sourceId: z.literal("overture_places"), matchedVia: z.enum(["primary", "hierarchy", "alternate"]), updateTime: z.string().max(40).nullable(), matchedLabel: z.string().max(80), sourceRecordId: z.string().max(120), sourceConfidence: z.number().min(0).max(1).nullable() }).strict();
const candidate = z.object({
  dedupeKey: z.string().regex(KEY), kind: z.literal("organization"), name: z.string().trim().min(1).max(200),
  category: z.object({ basic: z.string().max(80).nullable(), primary: z.string().max(80).nullable(), hierarchy: z.array(z.string().max(80)).max(10) }).strict(),
  address: z.object({ street: z.string().max(200).nullable(), locality: z.string().max(100).nullable(), region: z.string().max(60).nullable(), postcode: z.string().max(20).nullable() }).strict(),
  lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), distanceMiles: z.number().min(0).max(1000), opportunityType: z.string().max(60),
  attributes: z.record(z.string().regex(SAFE), z.string().regex(SAFE)).refine((a) => Object.keys(a).length <= 4), intent: z.null(),
  phone: z.object({ value: z.string().max(40), state: z.literal("discovered") }).strict().nullable(), website: z.string().max(300).nullable(),
  evidence: z.array(evidence).min(1).max(10), whyThisMatters: z.string().max(600), unknowns: z.array(z.string().max(200)).max(12),
}).strict();
const provenance = z.object({
  tool: z.literal("nodwright discovery-run"), release: z.string().regex(RELEASE_ID), startedAt: z.string().max(40),
  input: z.object({ bytes: z.number().int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).passthrough(),
  plan: z.object({ center: z.object({ lat: z.number(), lon: z.number() }), radiusMiles: z.number(), targetCategories: z.array(z.string()).max(40) }).passthrough(),
  synthetic: z.boolean().optional(), duckdbVersion: z.string().max(40).optional(), taxonomyRelease: z.string().max(60).optional(),
}).passthrough();
const scanShape = z.object({ status: z.enum(["succeeded", "partial", "failed"]), problems: z.array(z.string().max(500)).max(30), warnings: z.array(z.string().max(500)).max(50), conditions: z.array(z.string()).max(10), noOpportunitiesFound: z.boolean(), release: z.string().regex(RELEASE_ID), startedAt: z.string(), finishedAt: z.string(), counters: z.record(z.string(), z.number()), diagnostics: z.record(z.string(), z.unknown()), rejected: z.array(z.unknown()).max(500), candidates: z.array(z.unknown()).max(MAX_IMPORT_CANDIDATES) }).passthrough();

export type ImportRejectReason = "schema" | "out_of_area" | "category_not_in_strategy" | "unlicensed" | "release_mismatch" | "duplicate_in_file" | "unsafe_value";
export interface ImportReport { received: number; accepted: number; rejected: number; byReason: Partial<Record<ImportRejectReason, number>>; sample: { reason: ImportRejectReason; id: string | null; detail: string }[]; mismatches: string[] }
export type ImportValidation =
  | { ok: false; errors: string[] }
  | { ok: true; result: ScanResult; meta: NonNullable<PersistInput["meta"]>; idempotencyKey: string; origin: "owner_extract" | "synthetic_fixture"; report: ImportReport; warnings: string[] };

const cap = (v: string | null, n: number) => (v === null ? null : v.slice(0, n));
const safeUrl = (u: string | null) => { if (!u) return null; try { const x = new URL(u); return x.protocol === "https:" && !x.username && !x.password ? x.toString().slice(0, 300) : null; } catch { return null; } };

export function validateImport(input: { scanResult: unknown; provenance: unknown; plan: DiscoveryPlan; strategy: unknown; rawBytes?: number }): ImportValidation {
  const errors: string[] = [];
  if (input.rawBytes !== undefined && input.rawBytes > MAX_IMPORT_BYTES) return { ok: false, errors: [`the file is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MB`] };
  const s = scanShape.safeParse(input.scanResult); if (!s.success) return { ok: false, errors: [`scan-result.json is not a recognised scan result (${s.error.issues[0]?.path.join(".") || "root"}: ${s.error.issues[0]?.message})`] };
  const pv = provenance.safeParse(input.provenance); if (!pv.success) return { ok: false, errors: [`provenance.json is missing or not from the Nodwright discovery tool (${pv.error.issues[0]?.path.join(".") || "root"})`] };
  const scan = s.data; const prov = pv.data; const plan = input.plan;
  if (scan.release !== prov.release) errors.push(`release mismatch: scan says ${scan.release}, provenance says ${prov.release}`);
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  if (!same(prov.plan.center.lat, plan.center.lat) || !same(prov.plan.center.lon, plan.center.lon) || !same(prov.plan.radiusMiles, plan.radiusMiles)) errors.push("the files were produced for a different territory than the reviewed strategy");
  const want = [...plan.targetCategories].sort().join(","); if ([...prov.plan.targetCategories].sort().join(",") !== want) errors.push("the files were produced for different target categories than the reviewed strategy");
  if (scan.status === "failed" && scan.candidates.length > 0) errors.push("a failed scan cannot carry candidates");
  if (errors.length) return { ok: false, errors };

  const byReason: ImportReport["byReason"] = {}; const sample: ImportReport["sample"] = []; const rejectedExtra: RejectedRecord[] = [];
  const rej = (reason: ImportRejectReason, id: string | null, detail: string) => { byReason[reason] = (byReason[reason] ?? 0) + 1; if (sample.length < 50) sample.push({ reason, id, detail }); };
  const seen = new Set<string>(); const targets = new Set(plan.targetCategories); const kept: DiscoveryCandidate[] = [];
  for (const raw of scan.candidates) {
    const id = typeof (raw as { dedupeKey?: unknown })?.dedupeKey === "string" ? String((raw as { dedupeKey: string }).dedupeKey).slice(0, 80) : null;
    const c = candidate.safeParse(raw); if (!c.success) { rej("schema", id, c.error.issues[0]?.path.join(".") ?? "shape"); continue; }
    const v = c.data;
    if (seen.has(v.dedupeKey)) { rej("duplicate_in_file", v.dedupeKey, "appears more than once"); continue; } seen.add(v.dedupeKey);
    if (v.evidence.some((e) => e.release !== scan.release)) { rej("release_mismatch", v.dedupeKey, "evidence release differs from the file's release"); continue; }
    const d = distanceMiles(plan.center, { lat: v.lat, lon: v.lon }); if (!(d <= plan.radiusMiles * 1.01)) { rej("out_of_area", v.dedupeKey, `${Math.round(d)} miles from the centre`); continue; }
    const label = v.category.primary ?? v.category.basic; if (!label || !(targets.has(label) || (v.category.basic !== null && targets.has(v.category.basic)))) { rej("category_not_in_strategy", v.dedupeKey, "category is not one the reviewed strategy selected"); continue; }
    if (!v.evidence.every((e) => e.datasets.length > 0)) { rej("unlicensed", v.dedupeKey, "no provider recorded"); continue; }
    kept.push({ ...v, opportunityType: v.opportunityType as DiscoveryCandidate["opportunityType"], distanceMiles: Math.round(d * 10) / 10, website: safeUrl(v.website), name: v.name, address: { street: cap(v.address.street, 200), locality: v.address.locality, region: v.address.region, postcode: v.address.postcode }, intent: null });
  }
  const received = scan.candidates.length; const rejected = received - kept.length;
  for (const [reason, n] of Object.entries(byReason)) rejectedExtra.push({ reason: "malformed", sourceRecordId: null, name: null, detail: `import check "${reason}": ${n}` });
  // Preserve the file's own rejection sample; counters are recomputed for what was actually kept.
  const result = { ...(scan as unknown as ScanResult), candidates: kept, rejected: [...((scan.rejected as RejectedRecord[]) ?? []).slice(0, 200), ...rejectedExtra], counters: { ...(scan.counters as unknown as ScanResult["counters"]), emitted: kept.length } } as ScanResult;
  const warnings: string[] = []; if (rejected > 0) warnings.push(`${rejected} of ${received} businesses in the file were not imported (see the rejection report)`);
  let status = result.status; if (status === "succeeded" && rejected > 0) { status = "partial"; }
  const final = { ...result, status } as ScanResult;
  const origin = prov.synthetic === true ? "synthetic_fixture" : "owner_extract";
  const idempotencyKey = `import:${prov.input.sha256.slice(0, 24)}:${strategyHash(input.strategy).slice(0, 16)}:${scan.release}`;
  const bounds = { origin, tool: prov.tool, inputSha256: prov.input.sha256, inputBytes: prov.input.bytes, scanResultSha256: createHash("sha256").update(JSON.stringify(input.scanResult)).digest("hex").slice(0, 32), imported: true, notVerifiedByNodwright: "genuineness of the extract is the owner's attestation" };
  return { ok: true, result: final, origin, idempotencyKey, warnings, report: { received, accepted: kept.length, rejected, byReason, sample, mismatches: [] },
    meta: { bounds, downloadBytes: prov.input.bytes, taxonomyVersion: prov.taxonomyRelease, attribution: "Overture Maps Foundation; provider licences per record" } };
}
