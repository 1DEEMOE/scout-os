import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

/** SHA-256 hex of bytes. Used by the claim packet, which must not trust a declared hash. */
export function sha256Bytes(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

export interface ZipEntry {
  name: string;
  data: Buffer;
}

function safeName(name: string): Buffer {
  if (!name || name.includes("..") || name.startsWith("/") || name.includes("\\") || name.includes("\0")) {
    throw new Error("unsafe zip name");
  }
  return Buffer.from(name, "utf8");
}

/** ZIP archive, store method (no compression). Photos are already compressed. */
export function zipStore(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = safeName(entry.name);
    const crc = crc32(entry.data) >>> 0;
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    parts.push(local, entry.data);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + entry.data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, centralBuf, eocd]);
}

/** Reads a store-method zip this module wrote. Rejects odd names and compression. */
export function unzipStore(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let pos = 0;
  while (pos + 30 <= buf.length) {
    const sig = buf.readUInt32LE(pos);
    if (sig === 0x02014b50 || sig === 0x06054b50) break;
    if (sig !== 0x04034b50) throw new Error("not a zip");
    const method = buf.readUInt16LE(pos + 8);
    const size = buf.readUInt32LE(pos + 18);
    const nameLen = buf.readUInt16LE(pos + 26);
    const extraLen = buf.readUInt16LE(pos + 28);
    const name = buf.subarray(pos + 30, pos + 30 + nameLen).toString("utf8");
    if (method !== 0) throw new Error("only store-method zips are accepted");
    if (!name || name.includes("..") || name.startsWith("/") || name.includes("\\")) throw new Error("unsafe zip name");
    const start = pos + 30 + nameLen + extraLen;
    if (start + size > buf.length) throw new Error("truncated zip");
    out.set(name, Buffer.from(buf.subarray(start, start + size)));
    pos = start + size;
  }
  return out;
}

/** One-page text PDF. Enough for a human to read the seal; the zip holds the evidence. */
export function simplePdf(lines: string[]): Buffer {
  const safe = lines.slice(0, 42).map((line) => line.replace(/[^\x20-\x7e]/g, " ").slice(0, 100));
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = safe.map((line, i) => `BT /F1 11 Tf 48 ${760 - i * 16} Td (${esc(line)}) Tj ET`).join("\n");
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${Buffer.byteLength(stream)} >> stream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body));
    body += obj;
  }
  const xrefAt = Buffer.byteLength(body);
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(`${body}${xref}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`, "utf8");
}

export interface ClaimPhotoManifest {
  chainIndex: number;
  path: string;
  sha256: string;
  prevSha256: string | null;
  captureAt: string;
  gps: { lat: number; lng: number } | null;
  uploaderUserId: string;
  filename: string;
  integrityStatus: string;
}

export interface ClaimManifest {
  v: 1;
  jobId: string;
  exportedAt: string;
  trade: string;
  subject: Record<string, string | null>;
  summary: Record<string, string | null>;
  photos: ClaimPhotoManifest[];
  files: { path: string; sha256: string }[];
}

export interface PacketCheck {
  hashesMatch: boolean;
  chainIntact: boolean;
  problems: string[];
}

/** Re-hashes every file in a packet. A changed byte fails. Does not trust declared hashes. */
export function verifyClaimFiles(files: Map<string, Buffer>): PacketCheck {
  const problems: string[] = [];
  const manifestBytes = files.get("manifest.json");
  const seal = files.get("MANIFEST.sha256");
  if (!manifestBytes || !seal) return { hashesMatch: false, chainIntact: false, problems: ["missing manifest"] };
  if (sha256Bytes(manifestBytes) !== seal.toString("utf8").trim()) problems.push("manifest hash mismatch");
  let manifest: ClaimManifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8")) as ClaimManifest;
  } catch {
    return { hashesMatch: false, chainIntact: false, problems: ["manifest is not json"] };
  }
  for (const file of manifest.files ?? []) {
    const buf = files.get(file.path);
    if (!buf) problems.push(`missing ${file.path}`);
    else if (sha256Bytes(buf) !== file.sha256) problems.push(`hash mismatch ${file.path}`);
  }
  const photos = [...(manifest.photos ?? [])].sort((a, b) => a.chainIndex - b.chainIndex);
  photos.forEach((photo, i) => {
    const buf = files.get(photo.path);
    if (!buf) problems.push(`missing photo ${photo.path}`);
    else if (sha256Bytes(buf) !== photo.sha256) problems.push(`photo hash mismatch ${photo.path}`);
    const prev = i === 0 ? null : photos[i - 1]!.sha256;
    if ((photo.prevSha256 ?? null) !== prev) problems.push(`chain break at ${photo.chainIndex}`);
  });
  const chainIntact = !problems.some((p) => p.startsWith("chain") || p.startsWith("photo") || p.startsWith("missing photo"));
  return { hashesMatch: problems.length === 0, chainIntact, problems };
}

export function verifyClaimArchive(zip: Buffer): PacketCheck {
  let files: Map<string, Buffer>;
  try {
    files = unzipStore(zip);
  } catch (err) {
    return { hashesMatch: false, chainIntact: false, problems: [err instanceof Error ? err.message : "unreadable zip"] };
  }
  return verifyClaimFiles(files);
}
