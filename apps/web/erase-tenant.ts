// Owner-run, PRIVILEGED tenant erasure. Dry run by default.
//   DATABASE_URL_ADMIN=postgres://... pnpm --filter @wos/web exec tsx erase-tenant.ts --tenant=<uuid>
//   ... --tenant=<uuid> --apply --confirm=<uuid>      (really erases; one transaction)
// Needs a connection that bypasses row-level security and can DELETE (superuser / reviewed BYPASSRLS
// role), never app_user. Requires reviewed migration 0030 (it refuses otherwise). Before --apply:
// run a full export for the customer, and record the Tier 4 approval of a SECOND owner. Counts only are
// printed (no names, no ids beyond the tenant id you passed). Not covered: Better Auth users, backups,
// Gmail/Stripe/Twilio data.
import { createRequire } from "node:module";
import { executeErasure } from "@wos/core";

const require = createRequire(new URL("../../packages/db/package.json", import.meta.url));
const pg = require("pg") as typeof import("pg");

const url = process.env.DATABASE_URL_ADMIN;
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
const tenant = arg("tenant");
const apply = process.argv.includes("--apply");
if (!url || !tenant) { console.error("DATABASE_URL_ADMIN and --tenant=<uuid> are required"); process.exit(1); }
if (apply && arg("confirm") !== tenant) { console.error("--apply needs --confirm=<the same tenant uuid>"); process.exit(1); }

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const r = await executeErasure(client, tenant, { apply });
  const total = Object.values(r.deleted).reduce((a, b) => a + b, 0);
  console.log(apply ? "ERASED" : "DRY RUN (nothing changed)", JSON.stringify({ tenant: r.tenantId, rowsDeleted: total, byTable: r.deleted, retained: r.retained }));
  if (!apply) console.log("Re-run with --apply --confirm=<tenant uuid> to erase.");
} finally { await client.end(); }
