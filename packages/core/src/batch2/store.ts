import { and, desc, eq, like } from "drizzle-orm";
import { memoryRecords, type Tx } from "@wos/db";
import { AppError } from "../errors";

const CAP = 2000;

export async function readJson<T>(tx: Tx, scopeRef: string): Promise<T | null> {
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

export async function writeJson(tx: Tx, tenantId: string, scopeRef: string, value: unknown, userId: string): Promise<void> {
  const content = JSON.stringify(value);
  if (content.length < 1 || content.length > CAP) throw new AppError("VALIDATION", "That record is too large to store.");
  await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, scopeRef)));
  await tx.insert(memoryRecords).values({ tenantId, layer: "org", scopeRef, content, trust: "user", createdByUser: userId });
}

/** Insert-only. A second write with the same scope is a new row; callers use a unique scope. */
export async function appendJson(tx: Tx, tenantId: string, scopeRef: string, value: unknown, userId: string): Promise<void> {
  const content = JSON.stringify(value);
  if (content.length < 1 || content.length > CAP) throw new AppError("VALIDATION", "That record is too large to store.");
  await tx.insert(memoryRecords).values({ tenantId, layer: "org", scopeRef, content, trust: "user", createdByUser: userId });
}

export async function listJson<T>(tx: Tx, prefix: string, limit = 200): Promise<{ scopeRef: string; value: T }[]> {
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
      /* skip a corrupt interim row */
    }
  }
  return out;
}
