import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { markDatabaseDisposable } from "./disposable-guard";

// Seeds synthetic users, an org, and two tasks
// waiting for approval (tier 2 and tier 4). Runs in a child process so the
// test runner doesn't hold database connections.
export default function globalSetup() {
  // Declare the local e2e database disposable (idempotent). The fixture cleanup refuses any database without this marker.
  try { markDatabaseDisposable(process.env.E2E_ADMIN_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/wos_e2e"); } catch (e) { console.warn(`disposable marker not written: ${(e as Error).message.split("\n")[0]}`); }
  const out = execSync("npx tsx e2e/seed.ts", { cwd: path.resolve(import.meta.dirname, ".."), env: process.env }).toString();
  const json = out.trim().split("\n").at(-1)!;
  writeFileSync(path.resolve(import.meta.dirname, ".seed.json"), json);
}
