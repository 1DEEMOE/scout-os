import { and, desc, eq, like } from "drizzle-orm";
import { memoryRecords, type Tx } from "@wos/db";
import { AppError } from "../errors";

/** memory_records content cap (migration 0006). Interim rows must fit. */
export const INTERIM_CAP = 2000;

export async function readJson<T>(tx: Tx, tenantId: string, scopeRef: string, parse: (value: unknown) => T | null): Promise<T | null> {
  const rows = await tx
    .select({ content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, scopeRef)))
    .orderBy(desc(memoryRecords.createdAt))
    .limit(1);
  if (!rows[0]) return null;
  try {
    return parse(JSON.parse(rows[0].content));
  } catch {
    return null;
  }
}

export async function writeJson(tx: Tx, tenantId: string, scopeRef: string, value: unknown, userId: string): Promise<void> {
  const content = JSON.stringify(value);
  if (content.length > INTERIM_CAP) {
    throw new AppError("VALIDATION", "That record is too large for the interim store. The proposed tables in packages/db/proposed/ lift this cap after review.");
  }
  await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, scopeRef)));
  await tx.insert(memoryRecords).values({
    tenantId,
    layer: "org",
    scopeRef,
    content,
    trust: "verified",
    createdByUser: userId,
  });
}

export async function deleteJson(tx: Tx, tenantId: string, scopeRef: string): Promise<void> {
  await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, scopeRef)));
}

export async function listJson<T>(tx: Tx, tenantId: string, prefix: string, parse: (value: unknown) => T | null, limit = 200): Promise<T[]> {
  const rows = await tx
    .select({ content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), like(memoryRecords.scopeRef, `${prefix}%`)))
    .orderBy(desc(memoryRecords.createdAt))
    .limit(limit);
  const out: T[] = [];
  for (const row of rows) {
    try {
      const parsed = parse(JSON.parse(row.content));
      if (parsed) out.push(parsed);
    } catch {
      // A corrupt interim row is skipped. It is not shown as real data.
    }
  }
  return out;
}
