import { readFile } from "node:fs/promises";
import { asc, eq } from "drizzle-orm";
import { jobPhotos, tasks, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { requireFlag } from "../features/flags";
import { readOrgJson, writeOrgJson } from "../features/memory";
import { logger } from "../logger";
import { readJobRecord } from "../jobs/service";
import { ANY_ROLE, STAFF, inOrg, requireRole } from "../org/access";
import { photoAbsolutePath } from "./service";
import {
  sha256Bytes,
  simplePdf,
  unzipStore,
  verifyClaimArchive,
  verifyClaimFiles,
  zipStore,
  type ClaimManifest,
  type ClaimPhotoManifest,
  type PacketCheck,
} from "./packet";

/**
 * Insurance claim packet on top of the existing photo chain.
 * Off until the workspace turns on proof_of_work. The HTML download stays
 * available either way. Subject fields live in memory_records until proposed
 * 0031 (claim_subjects, claim_packet_exports) is reviewed.
 */

export const CLAIM_TRADES = ["auto_glass", "roofing", "other"] as const;
export type ClaimTrade = (typeof CLAIM_TRADES)[number];

export interface ClaimSubject {
  v: 1;
  trade: ClaimTrade;
  vin: string | null;
  glassPart: string | null;
  adasNote: string | null;
  roofSection: string | null;
  material: string | null;
  damageNote: string | null;
  insurerName: string | null;
  claimNumber: string | null;
  customerName: string | null;
}

const SUBJECT = (jobId: string) => `claim-subject:${jobId}`;

const VIN_MAP: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8,
  J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
};
const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

/** ISO 3779 shape and check digit. Empty is allowed; a present VIN must pass. */
export function vinOk(vin: string): boolean {
  const v = vin.toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const c = v[i]!;
    const n = c >= "0" && c <= "9" ? Number(c) : VIN_MAP[c];
    if (n === undefined) return false;
    sum += n * VIN_WEIGHTS[i]!;
  }
  const check = sum % 11;
  return v[8] === (check === 10 ? "X" : String(check));
}

function clip(value: string | null | undefined, max: number): string | null {
  const t = value?.trim();
  if (!t) return null;
  return t.slice(0, max);
}

export function normalizeClaimSubject(input: Partial<ClaimSubject> & { trade: string }): ClaimSubject {
  if (!CLAIM_TRADES.includes(input.trade as ClaimTrade)) throw new AppError("VALIDATION", "Trade must be auto glass, roofing, or other.");
  const vin = clip(input.vin, 17);
  if (vin && !vinOk(vin)) throw new AppError("VALIDATION", "That VIN doesn't check out. Enter all 17 characters, with no I, O, or Q.");
  return {
    v: 1,
    trade: input.trade as ClaimTrade,
    vin: vin ? vin.toUpperCase() : null,
    glassPart: clip(input.glassPart, 120),
    adasNote: clip(input.adasNote, 500),
    roofSection: clip(input.roofSection, 120),
    material: clip(input.material, 120),
    damageNote: clip(input.damageNote, 500),
    insurerName: clip(input.insurerName, 120),
    claimNumber: clip(input.claimNumber, 80),
    customerName: clip(input.customerName, 120),
  };
}

export async function getClaimSubject(input: { actorUserId: string; orgId: string; jobId: string }): Promise<ClaimSubject | null> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "claim_subject.read");
    await requireFlag(tx, "proof_of_work");
    return readOrgJson<ClaimSubject>(tx, SUBJECT(input.jobId));
  });
}

export async function saveClaimSubject(input: { actorUserId: string; orgId: string; jobId: string } & Partial<ClaimSubject> & { trade: string }): Promise<ClaimSubject> {
  const subject = normalizeClaimSubject(input);
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "claim_subject.save");
    await requireFlag(tx, "proof_of_work");
    await writeOrgJson(tx, input.orgId, SUBJECT(input.jobId), subject, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "claim_subject.save",
      target: `job:${input.jobId}`,
      tier: 1,
      outcome: "success",
      metadata: { trade: subject.trade, hasVin: subject.vin !== null },
    });
    return subject;
  });
}

function extOf(contentType: string): string {
  if (contentType.includes("png")) return "png";
  if (contentType.includes("webp")) return "webp";
  if (contentType.includes("gif")) return "gif";
  return "jpg";
}

interface Assembled {
  zip: Buffer;
  manifestSha256: string;
  chainIntact: boolean;
  photoCount: number;
  trade: string;
  problems: string[];
}

async function assemble(tx: Tx, input: { orgId: string; jobId: string }): Promise<Assembled> {
  const rows = await tx.select().from(jobPhotos).where(eq(jobPhotos.jobId, input.jobId)).orderBy(asc(jobPhotos.chainIndex));
  const [task] = await tx.select({ title: tasks.title, intent: tasks.intent }).from(tasks).where(eq(tasks.id, input.jobId));
  const job = await readJobRecord(tx, input.orgId, input.jobId);
  const subject = (await readOrgJson<ClaimSubject>(tx, SUBJECT(input.jobId))) ?? null;
  const photos: ClaimPhotoManifest[] = [];
  const binaries: { name: string; data: Buffer }[] = [];
  let chainBroken = false;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    let bytes: Buffer;
    try {
      bytes = await readFile(photoAbsolutePath(row.storageRef));
    } catch {
      chainBroken = true;
      continue;
    }
    const hash = sha256Bytes(bytes);
    if (hash !== row.sha256) chainBroken = true;
    const expectedPrev = i === 0 ? null : rows[i - 1]!.sha256;
    if ((row.prevSha256 ?? null) !== expectedPrev) chainBroken = true;
    const pathName = `photos/${String(row.chainIndex).padStart(3, "0")}-${row.sha256.slice(0, 12)}.${extOf(row.contentType)}`;
    photos.push({
      chainIndex: row.chainIndex,
      path: pathName,
      sha256: hash,
      prevSha256: row.prevSha256,
      captureAt: row.captureAt.toISOString(),
      gps: row.gpsLat != null && row.gpsLng != null ? { lat: row.gpsLat, lng: row.gpsLng } : null,
      uploaderUserId: row.uploaderUserId,
      filename: row.filename,
      integrityStatus: hash === row.sha256 && (row.prevSha256 ?? null) === expectedPrev ? row.integrityStatus : "broken_chain",
    });
    binaries.push({ name: pathName, data: bytes });
  }
  const trade = subject?.trade ?? "other";
  const summary: Record<string, string | null> = {
    jobTitle: task?.title ?? null,
    jobIntent: task?.intent ?? null,
    customerName: subject?.customerName ?? job?.customerName ?? null,
    customerEmail: job?.customerEmail ?? null,
    customerPhone: job?.customerPhone ?? null,
    packId: job?.packId ?? null,
    jobStatus: job?.status ?? null,
    vin: subject?.vin ?? null,
    glassPart: subject?.glassPart ?? null,
    adasNote: subject?.adasNote ?? null,
    roofSection: subject?.roofSection ?? null,
    material: subject?.material ?? null,
    damageNote: subject?.damageNote ?? null,
    insurerName: subject?.insurerName ?? null,
    claimNumber: subject?.claimNumber ?? null,
  };
  const summaryJson = Buffer.from(JSON.stringify(summary, null, 2), "utf8");
  const html = Buffer.from(packetHtml(input.jobId, trade, photos, summary, !chainBroken), "utf8");
  const pdf = simplePdf([
    "Nodwright claim packet",
    `Job ${input.jobId}`,
    `Trade ${trade}`,
    chainBroken ? "INTEGRITY PROBLEM" : "Photo hashes match the stored chain",
    ...photos.slice(0, 12).map((p) => `#${p.chainIndex} ${p.sha256}`),
    "The zip manifest is the evidence. This page is a reading copy.",
  ]);
  const fileList = [
    { path: "summary.json", sha256: sha256Bytes(summaryJson) },
    { path: "claim.html", sha256: sha256Bytes(html) },
    { path: "claim.pdf", sha256: sha256Bytes(pdf) },
    ...binaries.map((b) => ({ path: b.name, sha256: sha256Bytes(b.data) })),
  ];
  const manifest: ClaimManifest = {
    v: 1,
    jobId: input.jobId,
    exportedAt: new Date().toISOString(),
    trade,
    subject: {
      vin: subject?.vin ?? null,
      glassPart: subject?.glassPart ?? null,
      adasNote: subject?.adasNote ?? null,
      roofSection: subject?.roofSection ?? null,
      material: subject?.material ?? null,
      damageNote: subject?.damageNote ?? null,
      insurerName: subject?.insurerName ?? null,
      claimNumber: subject?.claimNumber ?? null,
      customerName: subject?.customerName ?? null,
    },
    summary,
    photos,
    files: fileList,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8");
  const manifestSha256 = sha256Bytes(manifestBytes);
  const zip = zipStore([
    { name: "manifest.json", data: manifestBytes },
    { name: "MANIFEST.sha256", data: Buffer.from(`${manifestSha256}\n`, "utf8") },
    { name: "summary.json", data: summaryJson },
    { name: "claim.html", data: html },
    { name: "claim.pdf", data: pdf },
    ...binaries,
  ]);
  return { zip, manifestSha256, chainIntact: !chainBroken, photoCount: photos.length, trade, problems: chainBroken ? ["stored chain or bytes do not match"] : [] };
}

function packetHtml(jobId: string, trade: string, photos: ClaimPhotoManifest[], summary: Record<string, string | null>, intact: boolean): string {
  const rows = photos
    .map((p) => `<tr><td>${p.chainIndex}</td><td><code>${p.sha256}</code></td><td>${p.captureAt}</td><td>${p.gps ? `${p.gps.lat}, ${p.gps.lng}` : "—"}</td><td>${p.uploaderUserId}</td><td>${p.integrityStatus}</td></tr>`)
    .join("");
  const facts = Object.entries(summary)
    .filter(([, v]) => v)
    .map(([k, v]) => `<li>${k}: ${escapeHtml(v!)}</li>`)
    .join("");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><title>Claim packet</title>
<style>body{font-family:Outfit,Segoe UI,sans-serif;margin:1rem;color:#0B1F17;background:#F7F6F2;max-width:960px}table{border-collapse:collapse;width:100%;table-layout:fixed}td,th{border:1px solid #ccc;padding:.4rem;overflow-wrap:anywhere;word-break:break-word}code{font-size:.75rem}</style>
</head><body><h1>Claim packet</h1><p>Job <code>${jobId}</code> · ${trade} · ${intact ? "hashes match" : "INTEGRITY PROBLEM"}</p>
<ul>${facts}</ul>
<table><thead><tr><th>#</th><th>SHA-256</th><th>Captured</th><th>GPS</th><th>Uploader</th><th>Status</th></tr></thead><tbody>${rows || '<tr><td colspan="6">No photos</td></tr>'}</tbody></table>
<p>nodwright · This packet records integrity checks. It does not by itself prove what the camera saw.</p></body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export async function exportClaimArchive(input: { actorUserId: string; orgId: string; jobId: string }): Promise<{ zip: Buffer; filename: string; manifestSha256: string; chainIntact: boolean; photoCount: number }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "claim_packet.export");
    await requireFlag(tx, "proof_of_work");
    const built = await assemble(tx, input);
    const check = verifyClaimArchive(built.zip);
    if (!check.hashesMatch) throw new AppError("CONFLICT", "The packet failed its own hash check and was not sealed.");
    await writeOrgJson(tx, input.orgId, `claim-export:${input.jobId}`, {
      v: 1,
      manifestSha256: built.manifestSha256,
      photoCount: built.photoCount,
      chainIntact: built.chainIntact,
      at: new Date().toISOString(),
    }, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "claim_packet.export",
      target: `job:${input.jobId}`,
      tier: 0,
      outcome: "success",
      metadata: { manifestSha256: built.manifestSha256, photoCount: built.photoCount, chainIntact: built.chainIntact, trade: built.trade },
    });
    logger.info({ tenantId: input.orgId, jobId: input.jobId, photoCount: built.photoCount, chainIntact: built.chainIntact }, "claim packet exported");
    return { zip: built.zip, filename: `claim-packet-${input.jobId.slice(0, 8)}.zip`, manifestSha256: built.manifestSha256, chainIntact: built.chainIntact, photoCount: built.photoCount };
  });
}

export async function recheckStoredClaim(input: { actorUserId: string; orgId: string; jobId: string }): Promise<PacketCheck & { manifestSha256: string }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "claim_packet.verify");
    await requireFlag(tx, "proof_of_work");
    const built = await assemble(tx, input);
    const check = verifyClaimArchive(built.zip);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "claim_packet.verify",
      target: `job:${input.jobId}`,
      tier: 0,
      outcome: check.hashesMatch ? "success" : "error",
      metadata: { hashesMatch: check.hashesMatch, chainIntact: check.chainIntact, problems: check.problems.length },
    });
    return { ...check, manifestSha256: built.manifestSha256 };
  });
}

/** Re-hashes a packet the caller holds, then compares its photo hashes to the stored chain. */
export async function verifyUploadedClaimPacket(input: { actorUserId: string; orgId: string; jobId: string; zip?: Buffer; files?: Map<string, Buffer> }): Promise<PacketCheck> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "claim_packet.verify_upload");
    await requireFlag(tx, "proof_of_work");
    const check = input.zip ? verifyClaimArchive(input.zip) : input.files ? verifyClaimFiles(input.files) : { hashesMatch: false, chainIntact: false, problems: ["no packet"] };
    const problems = [...check.problems];
    let manifest: ClaimManifest | null = null;
    try {
      const raw = input.files?.get("manifest.json") ?? (input.zip ? unzipStore(input.zip).get("manifest.json") : undefined);
      if (raw) manifest = JSON.parse(raw.toString("utf8")) as ClaimManifest;
    } catch {
      problems.push("manifest unreadable");
    }
    if (manifest && manifest.jobId !== input.jobId) problems.push("packet is for a different job");
    const stored = await tx.select({ sha256: jobPhotos.sha256 }).from(jobPhotos).where(eq(jobPhotos.jobId, input.jobId)).orderBy(asc(jobPhotos.chainIndex));
    const declared = new Set((manifest?.photos ?? []).map((p) => p.sha256));
    for (const row of stored) if (!declared.has(row.sha256)) problems.push("stored photo missing from packet");
    const hashesMatch = problems.length === 0;
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "claim_packet.verify_upload",
      target: `job:${input.jobId}`,
      tier: 0,
      outcome: hashesMatch ? "success" : "error",
      metadata: { hashesMatch, problems: problems.length },
    });
    return { hashesMatch, chainIntact: check.chainIntact && hashesMatch, problems };
  });
}
