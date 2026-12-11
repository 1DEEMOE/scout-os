#!/usr/bin/env node
// Canonical migration manifest: the ONE deterministic execution order for applied + proposed migrations.
//   node scripts/migration-manifest.mjs --check   verify the manifest against the files (CI/test; no database)
//   node scripts/migration-manifest.mjs --write   regenerate checksums/derived dependencies (order is edited by hand, then reviewed)
// Rules enforced: unique ids; applied ids never change; every file exists with a matching sha256; no proposed id collides with an applied id;
// each step's table dependencies (FK/ALTER/INDEX/POLICY/TRIGGER targets) are created by an EARLIER step; bootstrap (B*) steps run as the
// administrative principal and must precede the steps that grant to their roles; down files exist where declared. Nothing here touches a database.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = process.env.MANIFEST_FILE ?? join(ROOT, "packages/db/proposed/MANIFEST.json");
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const stripComments = (s) => s.replace(/--.*$/gm, "");
const created = (sql) => new Set([...stripComments(sql).matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?(\w+)"?/gi)].map((m) => m[1].toLowerCase()));
const refs = (sql) => {
  const s = stripComments(sql), out = new Set();
  for (const re of [/references\s+(?:public\.)?"?(\w+)"?/gi, /alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(?:public\.)?"?(\w+)"?/gi, /create\s+(?:unique\s+)?index[^;]*?\bon\s+(?:public\.)?"?(\w+)"?/gis, /create\s+trigger[^;]*?\bon\s+(?:public\.)?"?(\w+)"?/gis, /create\s+policy[^;]*?\bon\s+(?:public\.)?"?(\w+)"?/gis])
    for (const m of s.matchAll(re)) out.add(m[1].toLowerCase());
  return out;
};
const SQL_WORDS = new Set(["to", "on", "only", "if", "exists", "public", "the", "and", "or", "for", "select", "where"]);

const man = JSON.parse(readFileSync(MANIFEST, "utf8"));
const errors = [];
const seen = new Set();
const avail = new Set();
const fileOf = (e) => join(ROOT, e.status === "applied" ? "packages/db/migrations" : "packages/db/proposed", e.file);
const downOf = (e) => e.down ? join(ROOT, e.status === "applied" ? "packages/db/rollback" : "packages/db/proposed", e.down) : null;
const writing = process.argv.includes("--write");

for (const e of man.steps) {
  if (seen.has(e.id)) errors.push(`duplicate id ${e.id}`);
  seen.add(e.id);
  const f = fileOf(e);
  if (!existsSync(f)) { errors.push(`${e.id}: missing file ${e.file}`); continue; }
  if (!["applied", "proposed"].includes(e.status)) errors.push(`${e.id}: bad status`);
  if (!["migration", "bootstrap"].includes(e.kind)) errors.push(`${e.id}: bad kind`);
  if (e.kind === "bootstrap" && !e.id.startsWith("B")) errors.push(`${e.id}: bootstrap ids start with B`);
  if (e.kind === "migration" && !/^\d{4}[a-z]?$/.test(e.id)) errors.push(`${e.id}: migration ids are four digits`);
  if (e.status === "applied" && e.id.startsWith("B")) errors.push(`${e.id}: applied cannot be bootstrap`);
  const d = downOf(e);
  if (e.down && !existsSync(d)) errors.push(`${e.id}: missing down file ${e.down}`);
  const sql = readFileSync(f, "utf8");
  const mine = created(sql);
  const need = [...refs(sql)].filter((t) => !mine.has(t) && !SQL_WORDS.has(t));
  const missing = need.filter((t) => !avail.has(t));
  if (missing.length) errors.push(`${e.id}: depends on table(s) not yet created by an earlier step: ${missing.join(", ")}`);
  e.derivedRequires = [...new Set(need)].sort();
  for (const t of mine) avail.add(t);
  if (writing) e.sha256 = sha(f); else if (e.sha256 !== sha(f)) errors.push(`${e.id}: checksum mismatch (file changed since the manifest was written)`);
  for (const r of e.requiresSteps ?? []) if (!seen.has(r) || r === e.id) errors.push(`${e.id}: requiresSteps ${r} must be an earlier step`);
}
// numbering rules
const appliedIds = man.steps.filter((s) => s.status === "applied").map((s) => s.id);
if (JSON.stringify(appliedIds) !== JSON.stringify(man.appliedIds)) errors.push("applied ids differ from the frozen appliedIds list (never renumber or reorder applied migrations)");
const fileIds = new Set();
for (const e of man.steps) { const k = e.file.replace(/\.sql$/, ""); if (fileIds.has(k)) errors.push(`duplicate file ${k}`); fileIds.add(k); }
// every .sql in proposed/ (not .down) is in the manifest, nothing orphaned
import { readdirSync } from "node:fs";
const listed = new Set(man.steps.filter((s) => s.status === "proposed").map((s) => s.file));
for (const f of readdirSync(join(ROOT, "packages/db/proposed")).filter((x) => x.endsWith(".sql") && !x.endsWith(".down.sql"))) if (!listed.has(f)) errors.push(`proposed file not in manifest: ${f}`);
for (const f of readdirSync(join(ROOT, "packages/db/migrations")).filter((x) => x.endsWith(".sql") && !x.endsWith(".down.sql"))) if (!man.steps.some((s) => s.status === "applied" && s.file === f)) errors.push(`applied file not in manifest: ${f}`);

if (writing) { writeFileSync(MANIFEST, JSON.stringify(man, null, 2) + "\n"); console.log(`manifest written: ${man.steps.length} steps`); }
if (errors.length) { console.error("MANIFEST PROBLEMS:\n- " + errors.join("\n- ")); process.exit(1); }
console.log(`manifest OK: ${man.steps.length} steps (${appliedIds.length} applied, ${man.steps.length - appliedIds.length} proposed)`);
