import { and, desc, eq, like } from "drizzle-orm";
import { memoryRecords, type Tx } from "@wos/db";
import { AppError } from "../errors";

/** Same cap as the other interim stores (migration 0006). */
const CAP = 2000;

export async function readOrgJson<T>(tx: Tx, scopeRef: string): Promise<T | null> {
  const [row] = await tx
    .select({ content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, scopeRef)))
    .orderBy(desc(memoryRecords.createdAt))
    .limit(1);
  if (!row) return null;
  try {
    return JSON.parse(row.content) as T;
  } catch {
    return null;
  }
}

export async function writeOrgJson(tx: Tx, tenantId: string, scopeRef: string, value: unknown, userId: string): Promise<void> {
  const content = JSON.stringify(value);
  if (content.length < 1 || content.length > CAP) throw new AppError("VALIDATION", "That record is too large to store.");
  await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, scopeRef)));
  await tx.insert(memoryRecords).values({
    tenantId,
    layer: "org",
    scopeRef,
    content,
    trust: "user",
    createdByUser: userId,
  });
}

export async function deleteOrgJson(tx: Tx, tenantId: string, scopeRef: string): Promise<void> {
  await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, scopeRef)));
}

export async function listOrgJson<T>(tx: Tx, prefix: string, limit = 100): Promise<{ scopeRef: string; value: T }[]> {
  const rows = await tx
    .select({ scopeRef: memoryRecords.scopeRef, content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.layer, "org"), like(memoryRecords.scopeRef, `${prefix}%`)))
    .orderBy(desc(memoryRecords.createdAt))
    .limit(limit);
  const out: { scopeRef: string; value: T }[] = [];
  for (const row of rows) {
    try {
      out.push({ scopeRef: row.scopeRef, value: JSON.parse(row.content) as T });
    } catch {
      // A corrupt interim row is skipped, not thrown into the page.
    }
  }
  return out;
}
