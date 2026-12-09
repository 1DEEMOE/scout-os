import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";

/**
 * Guarded removal of SYNTHETIC fixture rows from append-only tables.
 *
 * Why this exists: the outcome and Autopilot audit tables are append-only (a trigger blocks UPDATE and DELETE for every role). Test fixtures write
 * clearly tagged synthetic rows there, and removing them needs the database administrator with triggers bypassed for ONE transaction.
 * That is a sensitive integrity boundary, so it is never gated by a name or an environment variable alone. Every one of these must hold:
 *
 *  1. Target URL is on this computer (loopback host or unix socket) and names an allowed disposable database.
 *  2. A database holding any user outside the reserved .test domain can never be marked (content check at marking time).
 *     The database carries a marker (a COMMENT on the database) that equals a secret held only in a local, git-ignored file. Both are written
 *     by `markDatabaseDisposable`, run deliberately against the disposable test database. Production has neither.
 *  3. The same check is repeated INSIDE the cleanup transaction, against the live server (database name, marker, server address),
 *     so there is no gap between "verified" and "deleted". If it fails the script raises and nothing runs.
 *  4. Only tagged rows in an explicit list of tenants are removed; a row-count cap applies; and untagged rows are counted before and after,
 *     the transaction raising (and rolling back) if they differ.
 *  5. The bypass is `SET LOCAL session_replication_role = replica`: it ends with the transaction (commit, rollback or a killed connection).
 *     Triggers are never disabled with ALTER TABLE, so an interruption cannot leave append-only protection off.
 *
 * Application code never imports this file and the application database roles cannot change session_replication_role (superuser only).
 */
export const MARKER_PREFIX = "nodwright-disposable-e2e:";
export const DEFAULT_DB = /^wos_e2e$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]", ""]);
export const defaultMarkerFile = path.resolve(import.meta.dirname, ".disposable-marker");

export type Target = { host: string; db: string; user: string };

/** Structural check of the URL alone (not sufficient by itself; see the header). Throws when the target is not an allowed disposable database. */
export function checkTarget(url: string, allowedDb: RegExp = DEFAULT_DB): Target {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error("fixture cleanup refused: the database URL is not valid"); }
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") throw new Error("fixture cleanup refused: not a PostgreSQL URL");
  const host = decodeURIComponent(u.hostname).toLowerCase();
  if (!LOOPBACK.has(host) && !host.startsWith("/")) throw new Error(`fixture cleanup refused: ${host} is not on this computer`);
  const db = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!allowedDb.test(db)) throw new Error(`fixture cleanup refused: ${db || "(no database)"} is not an allowed disposable database`);
  return { host, db, user: decodeURIComponent(u.username) };
}

export function readMarker(file: string = defaultMarkerFile): string | null {
  if (!existsSync(file)) return null;
  const v = readFileSync(file, "utf8").trim();
  return /^[0-9a-f-]{36}$/.test(v) ? v : null;
}

const psql = (url: string, args: string[], input?: string) => execFileSync("psql", [url, "-X", "-q", "-v", "ON_ERROR_STOP=1", ...args], { input, stdio: ["pipe", "pipe", "pipe"] }).toString();

/** Deliberate, explicit act: declare this database disposable. Writes the marker to the database and to the local file. */
export function markDatabaseDisposable(adminUrl: string, opts: { allowedDb?: RegExp; markerFile?: string } = {}): void {
  const t = checkTarget(adminUrl, opts.allowedDb);
  const file = opts.markerFile ?? defaultMarkerFile;
  // A fourth, content-based safeguard: a database holding any user outside the reserved ".test" domain (RFC 2606, never a real address) is not marked,
  // even if it is reached through a local tunnel and happens to have the right name. A missing users table also refuses (fail closed).
  let real: string;
  try { real = psql(adminUrl, ["-tA", "-c", "SELECT count(*) FROM users WHERE email !~* '\\.test$'"]).trim(); } catch { throw new Error("fixture marking refused: could not confirm that every user is a test user"); }
  if (real !== "0") throw new Error(`fixture marking refused: ${real} user(s) are not on the reserved .test domain, so this does not look like a disposable test database`);
  const id = readMarker(file) ?? randomUUID();
  psql(adminUrl, ["-c", `COMMENT ON DATABASE "${t.db}" IS '${MARKER_PREFIX}${id}'`]);
  writeFileSync(file, id + "\n", { mode: 0o600 });
}

export type TableSpec = { table: string; /** fixed SQL predicate that selects only tagged synthetic rows (never user input) */ where: string };
export type Cleanup = { adminUrl: string; tenants: string[]; tables: TableSpec[]; /** fixed SQL run in the same transaction after the deletes */ after?: string; maxRows?: number; allowedDb?: RegExp; markerFile?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IDENT = /^[a-z_][a-z0-9_]*$/;

export function buildCleanupScript(tables: TableSpec[], hasAfter: boolean): string {
  const scope = (w: string) => `((${w}) AND tenant_id = ANY(:'tenants'::uuid[]))`;
  const refuse = (msg: string) => `DO $$ BEGIN RAISE EXCEPTION '${msg}'; END $$;`;
  const out: string[] = ["\\set ON_ERROR_STOP on", "BEGIN;"];
  out.push(`SELECT (current_database() = :'db'
  AND coalesce(shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database'), '') = :'expected'
  AND (inet_server_addr() IS NULL OR inet_server_addr() <<= '127.0.0.0/8'::inet OR inet_server_addr() = '::1'::inet)) AS ok \\gset`);
  out.push("\\if :ok", "\\else", refuse("fixture cleanup refused: database identity could not be verified"), "\\endif");
  tables.forEach((t, i) => {
    out.push(`SELECT count(*) AS n${i} FROM ${t.table} WHERE ${scope(t.where)} \\gset`);
    out.push(`SELECT (:n${i} > :max) AS over${i} \\gset`, `\\if :over${i}`, refuse(`fixture cleanup refused: more rows than the cap in ${t.table}`), "\\endif");
    out.push(`SELECT count(*) AS other${i} FROM ${t.table} WHERE NOT ${scope(t.where)} \\gset`);
  });
  out.push("SET LOCAL session_replication_role = replica;");
  tables.forEach((t) => out.push(`DELETE FROM ${t.table} WHERE ${scope(t.where)};`));
  tables.forEach((t, i) => {
    out.push(`SELECT (count(*) = :other${i}) AS same${i} FROM ${t.table} WHERE NOT ${scope(t.where)} \\gset`, `\\if :same${i}`, "\\else", refuse(`fixture cleanup refused: untagged rows changed in ${t.table}`), "\\endif");
  });
  if (hasAfter) out.push(":after;");
  out.push("COMMIT;");
  return out.join("\n") + "\n";
}

/** Removes the tagged rows, or throws and removes nothing. */
export function guardedCleanup(c: Cleanup): void {
  const t = checkTarget(c.adminUrl, c.allowedDb);
  const marker = readMarker(c.markerFile);
  if (!marker) throw new Error("fixture cleanup refused: this computer has no disposable-database marker (run the e2e setup against the disposable database first)");
  if (!c.tenants.length || !c.tenants.every((x) => UUID.test(x))) throw new Error("fixture cleanup refused: tenants must be an explicit list of workspace ids");
  if (!c.tables.length || !c.tables.every((x) => IDENT.test(x.table))) throw new Error("fixture cleanup refused: invalid table list");
  const script = buildCleanupScript(c.tables, !!c.after);
  const args = ["-v", `db=${t.db}`, "-v", `expected=${MARKER_PREFIX}${marker}`, "-v", `tenants={${c.tenants.join(",")}}`, "-v", `max=${c.maxRows ?? 500}`, "-f", "-"];
  if (c.after) args.splice(0, 0, "-v", `after=${c.after}`);
  psql(c.adminUrl, args, script);
}
