import { closePool } from "@wos/db";
import { operatorSetPlan } from "@wos/core";

/**
 * Test mechanism for the Convergence B journeys (disposable e2e database only). Puts one workspace, by id, on the Pro plan, which is how an
 * operator enables Lead Finder for a client. Nothing else is changed. Usage: tsx e2e/journey-b-fixture.ts --plan-org <workspace id>
 */
if (!/wos_e2e/.test(process.env.DATABASE_URL ?? "")) throw new Error("refusing to run against a database that is not wos_e2e");
const i = process.argv.indexOf("--plan-org");
const id = process.argv[i + 1];
if (i < 0 || !id || !/^[0-9a-f-]{36}$/.test(id)) throw new Error("usage: --plan-org <uuid>");
await operatorSetPlan(id, "scout_pro", "convergence B journey");
await closePool();
console.log(id);
