/**
 * Finding F4 on a disposable database: a non-roofing workspace set up BEFORE 0068 (and 0046/0069) reports
 * pending_database_update; after the migrations are applied, readiness offers to finish setup from the area
 * already recorded, and finishLeadFinderSetup makes it ready. Prints TRANSITION_JSON. Scratch databases only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { chooseIndustry, clearCheckCache, configureEngine, createOrg, MockModelProvider, ModelRouter, scoutTools, ToolRegistry, finishLeadFinderSetup, getBusinessProfile, getOnboardingState, saveBasics, stopBoss } from "../src/index";
import { closePool } from "@wos/db";
import { ownerQuery, seedUser } from "../../db/test/helpers";
import { requireScratchDatabase } from "./scratch-guard";

requireScratchDatabase();
configureEngine({ router: new ModelRouter([new MockModelProvider(() => ({ text: "", toolCalls: [] }))], "mock"), tools: new ToolRegistry().register(...scoutTools()), retryBaseSeconds: 1 });
const sqlOf = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../../db/proposed", file), "utf8");
const who = { actorUserId: `transition-owner-${Date.now()}`, orgId: "" };
await seedUser(who.actorUserId, `${who.actorUserId}@example.test`, "Transition owner (SYNTHETIC)");
who.orgId = (await createOrg({ actorUserId: who.actorUserId, name: "SYNTHETIC Later Air" })).orgId;
await chooseIndustry({ ...who, industry: "hvac" as never });
const before = await saveBasics({ ...who, name: "SYNTHETIC Later Air", timezone: "America/Chicago", zip: "75201" });
const steps: Record<string, unknown> = { before: before.leadFinder, areaBefore: before.serviceAreaSummary };
// One transaction, as wos_owner, in manifest order.
await ownerQuery(["BEGIN;", ...["0046_lead_engine_packs.sql", "0069_lead_engine_kinds_reconcile.sql", "0068_business_profile_verticals.sql"].map(sqlOf), "COMMIT;"].join("\n"));
clearCheckCache(); // a running app sees the change within the 60 s cache window
const after = await getOnboardingState(who);
steps.afterMigrations = after.leadFinder;
steps.profileBeforeFinish = await getBusinessProfile(who);
const done = await finishLeadFinderSetup(who);
steps.afterFinish = done.leadFinder;
const profile = await getBusinessProfile(who);
steps.profileAfterFinish = profile ? { vertical: profile.vertical, status: profile.status, serviceArea: profile.serviceArea } : null;
console.log("TRANSITION_JSON " + JSON.stringify(steps));
await stopBoss().catch(() => undefined);
await closePool();
