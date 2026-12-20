import { readFileSync } from "node:fs";
import path from "node:path";
import { guardedCleanup } from "./disposable-guard";

/**
 * Removes the acquisition-setup records (draft and reviewed plan) that the onboarding specs create in the e2e workspaces, so every run
 * starts from "never set up". Only rows with the acquisition-setup scope are removed, only in the listed workspaces, only on the disposable
 * e2e database. Audit entries are append-only and stay. Run with --cleanup.
 */
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { emptyOrgId: string; scoutOrgId: string; intelOrgId: string };
const admin = process.env.E2E_ADMIN_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/wos_e2e";
if (process.argv.includes("--cleanup")) {
  guardedCleanup({ adminUrl: admin, tenants: [seed.emptyOrgId, seed.scoutOrgId, seed.intelOrgId], tables: [{ table: "memory_records", where: "layer = 'org' AND scope_ref LIKE 'acquisition-setup:%'" }] });
  console.log("acquisition setup records removed");
}
