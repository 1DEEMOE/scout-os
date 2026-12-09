import { createHash, timingSafeEqual } from "node:crypto";
import { getAppPool, getAuthPool, PGBOSS_SCHEMA, intelligenceReadiness } from "@wos/db";
import { integrations } from "@wos/core";
import { missingSchema } from "@/server/schema-readiness";

export const dynamic = "force-dynamic";

function tokenMatches(presented: string | null, expected: string | undefined): boolean {
  if (!expected || !presented) return false;
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * Liveness for load balancers. The public body is only `{ ok }`.
 * Queue depth and breaker names require `WOS_HEALTHZ_TOKEN` in
 * `x-wos-health-token` (compared by hashing both sides, so length does not leak).
 * A database this build cannot use answers 503. A missing pg-boss schema does not.
 */
export async function GET(req?: Request) {
  // Both connections must work: the general application pool and the least-privilege authentication pool (B-DB-1). The schema inspection
  // runs on the application pool because information_schema only lists columns the connecting role may use.
  const pool = getAppPool();
  try {
    await pool.query("SELECT 1");
    await getAuthPool().query("SELECT 1");
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }

  // Fail closed (review F02): a schema inspection that errors is NOT "nothing missing". It is unknown, and unknown is not healthy.
  let schema: string[];
  try {
    schema = await missingSchema(pool);
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
  if (schema.length) return Response.json({ ok: false }, { status: 503 });

  const authed = tokenMatches(req?.headers.get("x-wos-health-token") ?? null, process.env.WOS_HEALTHZ_TOKEN);
  if (!authed) return Response.json({ ok: true });

  let queueBacklog: number | null;
  try {
    const backlog = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM ${PGBOSS_SCHEMA}.job WHERE state IN ('created', 'retry')`,
    );
    queueBacklog = Number(backlog.rows[0]?.n ?? 0);
  } catch {
    queueBacklog = null;
  }
  const breakers = integrations.snapshot();
  // Token-gated only. The public body above stays { ok }. This runs the same restricted-role readiness checks as scripts/staging-readiness.ts as the web login.
  const readiness = await intelligenceReadiness((sql, params) => pool.query(sql, params as unknown[]), "app");
  return Response.json({
    intelligence: { ready: readiness.ready, failing: readiness.checks.filter((c) => !c.ok).map((c) => c.id) },
    ok: true,
    degraded: breakers.filter((b) => b.state === "open").map((b) => b.name),
    queueBacklog,
    schema,
  });
}
