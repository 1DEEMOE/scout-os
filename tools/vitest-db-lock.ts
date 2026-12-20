// Prevents two vitest runs from sharing one mutable test database.
// Acquired once per run (globalSetup); a second concurrent run on the same
// database fails fast with an explanation instead of producing false failures.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";

function alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }

export default function setup(): () => void {
  const url = process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL ?? "default";
  const dir = join(tmpdir(), `wos-vitest-db-${createHash("sha256").update(url).digest("hex").slice(0, 12)}.lock`);
  const claim = (): void => { mkdirSync(dir); writeFileSync(join(dir, "pid"), String(process.pid)); };
  try { claim(); } catch {
    let holder = NaN;
    try { holder = Number(readFileSync(join(dir, "pid"), "utf8")); } catch { /* unreadable: treat as stale */ }
    if (Number.isFinite(holder) && alive(holder)) {
      throw new Error(`Another vitest run (pid ${holder}) is using this test database. Concurrent suites share mutable state and give false failures. Wait for it to finish, or point TEST_DATABASE_URL at a separate database.`);
    }
    rmSync(dir, { recursive: true, force: true }); claim(); // stale lock from a dead run
  }
  return () => { rmSync(dir, { recursive: true, force: true }); };
}
