import { and, eq, like } from "drizzle-orm";
import { memoryRecords, type Tx } from "@wos/db";
import { AppError } from "../errors";

/** memory_records content cap (migration 0006). */
const CAP = 2000;

export async function putOrgMemory(
  tx: Tx,
  tenantId: string,
  userId: string,
  scopeRef: string,
  value: unknown,
  trust: "user" | "verified" = "verified",
): Promise<void> {
  const content = JSON.stringify(value);
  if (content.length < 1 || content.length > CAP) throw new AppError("VALIDATION", "That record is too long to store.");
  await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, scopeRef)));
  await tx.insert(memoryRecords).values({ tenantId, layer: "org", scopeRef, content, trust, createdByUser: userId });
}

export async function readOrgMemory<T>(tx: Tx, tenantId: string, scopeRef: string): Promise<T | null> {
  const [row] = await tx
    .select({ content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, scopeRef)))
    .limit(1);
  if (!row) return null;
  try {
    return JSON.parse(row.content) as T;
  } catch {
    return null;
  }
}

export async function listOrgMemory<T>(tx: Tx, tenantId: string, prefix: string): Promise<{ scopeRef: string; value: T; createdAt: Date }[]> {
  const rows = await tx
    .select({ scopeRef: memoryRecords.scopeRef, content: memoryRecords.content, createdAt: memoryRecords.createdAt })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), like(memoryRecords.scopeRef, `${prefix}%`)))
    .limit(500);
  const out: { scopeRef: string; value: T; createdAt: Date }[] = [];
  for (const row of rows) {
    try {
      out.push({ scopeRef: row.scopeRef, value: JSON.parse(row.content) as T, createdAt: row.createdAt });
    } catch {
      // A bad row is skipped. It is not treated as a zero.
    }
  }
  return out;
}
