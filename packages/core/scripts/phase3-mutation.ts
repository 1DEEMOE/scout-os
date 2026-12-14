/**
 * Phase 3 mutation runner (signal ingestion). Each mutation applies ONE deliberate defect to a source or proposed-SQL file, runs the Phase 3 test set,
 * and REQUIRES a failure; the file is always restored. EQUIVALENT mutations carry a written reason; SKIPPED means the find pattern was not unique
 * (never counted as killed). Run: npx tsx packages/core/scripts/phase3-mutation.ts [filter]
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");
type Edit = [string, string];
interface Mutation { id: string; what: string; file: string; edits: Edit[]; equivalent?: string }
const M = (id: string, what: string, file: string, ...edits: Edit[]): Mutation => ({ id, what, file, edits });
const SQL = "packages/db/proposed/0051_signal_ingestion_foundation.sql";
const GW = "packages/core/src/signals/gateway";

export const MUTATIONS: Mutation[] = [
  // ---- database (proposed 0051) ----
  M("Q1", "SQL: lease token not required to complete (stale worker can commit)", SQL, ["AND s.status = 'leased' AND s.lease_token = p_token AND s.lease_expires_at > clock_timestamp()", "AND s.status = 'leased' AND s.lease_expires_at > clock_timestamp()"]),
  M("Q2", "SQL: lease expiry not enforced at completion (expired lease can commit)", SQL, ["AND s.lease_token = p_token AND s.lease_expires_at > clock_timestamp()", "AND s.lease_token = p_token"]),
  M("Q3", "SQL: endpoint overlap not refused at activation (two owners at once)", SQL, ["RAISE EXCEPTION 'endpoint_already_assigned';", "NULL;"]),
  M("Q4", "SQL: ambiguous endpoint resolved instead of quarantined", SQL, ["  IF n = 1 THEN\n", "  IF n >= 1 THEN\n"]),
  M("Q5", "SQL: reconciliation coverage does not require completion after the window", SQL, ["AND r.completed_at > p_until)", ")"]),
  M("Q6", "SQL: reconciliation coverage ignores the window bounds", SQL, ["AND r.window_start <= p_since AND r.window_end >= p_until", ""]),
  M("Q7", "SQL: reconciliation coverage counts incomplete runs", SQL, ["AND r.source_system = p_source AND r.status = 'complete'", "AND r.source_system = p_source"]),
  M("Q8", "SQL: replay conflict (same id, different body) reported as duplicate", SQL, ["    IF r.body_fingerprint = p_body_fp THEN", "    IF true THEN"]),
  M("Q9", "SQL: replay identity not isolated by endpoint generation", SQL, ["AND l.endpoint_generation = p_generation AND l.replay_hmac = ANY (p_hmacs) LIMIT 1 FOR UPDATE", "AND l.replay_hmac = ANY (p_hmacs) LIMIT 1 FOR UPDATE"]),
  M("Q10", "SQL: provenance no longer ties fresh-intent eligibility to an authoritative source", SQL, ["  CHECK (fresh_intent_eligible = (provenance IN ('provider_authoritative', 'authenticated_mailbox')))\n", "  CHECK (true)\n"]),
  M("Q11", "SQL: form registration accepts verified (provider) events", SQL, ["OR e.verification_status <> 'unverified' THEN RAISE EXCEPTION 'not an unverified form event of this tenant'", "THEN RAISE EXCEPTION 'not an unverified form event of this tenant'"]),
  { ...M("Q12", "SQL: form registration accepts non-form sources", SQL, ["OR e.source_system NOT IN ('web_form', 'front_desk')", ""]), equivalent: "defense in depth: 0049 CHECK forbids an unverified event from any non-form source (asserted in p3-web-form-signal), so the status guard rejects the same events" },
  // ---- gateway / store ----
  M("T1", "gateway: URL-token tenant no longer cross-checked against the endpoint registry", `${GW}/twilio-sms.ts`, ["if (resolved.tenantId !== input.expectedTenantId) {", "if (false as boolean) {"]),
  M("T2", "gateway: opt-out keyword not recorded as an unsubscribe", `${GW}/twilio-sms.ts`, ['kind: input.isOptOut ? "unsubscribe" : "inbound_message"', 'kind: "inbound_message"']),
  M("T3", "gateway: request accepted without a verified signature", `${GW}/twilio-sms.ts`, ["  if (!proof) {\n    await deps.store.count", "  if (false as boolean) {\n    await deps.store.count"]),
  M("T4", "gateway: destination number not used for endpoint resolution (account-only lookup)", `${GW}/twilio-sms.ts`, ['hmacSha256(deriveSubkey(ring, "relay", v, ["endpoint", "twilio", accountSid]), lengthPrefixed(["twilio", accountSid, toValue]))', 'hmacSha256(deriveSubkey(ring, "relay", v, ["endpoint", "twilio", accountSid]), lengthPrefixed(["twilio", accountSid, ""]))']),
  M("T5", "store: event row tenant not compared to the resolved tenant", "packages/db/src/signal-ingest.ts", ['if (i.row.tenant_id !== i.tenantId) throw new Error("tenant_mismatch");', ""]),
  M("T6", "keyring: one master may serve two purposes", `${GW}/keyring-config.ts`, ['if (prev !== undefined) return reject("invalid_key_material");', ""]),
  M("T7", "keyring: missing key material tolerated (falls to parse)", `${GW}/keyring-config.ts`, ['if (raw === undefined || raw.trim() === "") return reject("missing_secret");', ""]),
  { ...M("T8", "web form: client trust claims not rejected", `${GW}/web-form.ts`, ["  assertNoClientTrustClaims(i.clientClaims);\n  const now", "  const now"]), equivalent: "defense in depth: buildFormEvent (contracts.ts) re-asserts the same claims first with the same rejection; buildFormSignalRow behavior is unchanged" },
  // ---- reconciliation / hold ----
  M("R1", "reconciliation: historical ownership uses the CURRENT owner (time ignored)", `${GW}/reconciliation.ts`, ["endpointHmacs(endpointRing, i.accountRef, to.value), m.sentAt);", "endpointHmacs(endpointRing, i.accountRef, to.value), null);"]),
  M("R2", "reconciliation: another tenant's STOP is applied to this tenant", `${GW}/reconciliation.ts`, ["if (owner.tenantId !== i.tenantId) { matched++; continue; }", ""]),
  M("R3", "reconciliation: incomplete provider listing still grants coverage", `${GW}/reconciliation.ts`, ['if (!r.complete) return { status: "incomplete_listing" };', ""]),
  M("R4", "hold release: coverage not required (caller assertion enough)", `${GW}/reconciliation.ts`, ['if (!ok) return { released: false, reason: "reconciliation_not_covering_window" };', ""]),
  M("R5", "hold release: future windows accepted", `${GW}/reconciliation.ts`, [" || w.until.getTime() > Date.now()", ""]),
  M("R6", "hold release: global hold released without covering every tenant", `${GW}/reconciliation.ts`, ["(await reconciler.uncoveredTenants(w.since, w.until)) === 0", "true"]),
  M("R7", "hold release: attested (caller note) release still allowed in production mode", "packages/core/src/compliance/dispatch-hold.ts", ['via === "attested" && process.env.WOS_REQUIRE_VERIFIED_HOLD_RELEASE === "on"', "false"]),
  M("R8", "reconciliation: unresolved uncertain deliveries recorded as accepted", `${GW}/reconciliation.ts`, ['if (r.state === "accepted" && r.providerRef) {', 'if (r.state !== "not_accepted") {']),
  // ---- processing / route / runtime ----
  M("W1", "processing: unstable failure codes stored verbatim", `${GW}/processing.ts`, ['if ((outcome.kind === "retry" || outcome.kind === "parked") && !CODE.test(outcome.code))', "if (false as boolean)"]),
  M("W2", "processing: a lost lease is counted as success", `${GW}/processing.ts`, ["catch { out.leaseLost++; }", "catch { out.completed++; }"]),
  M("W3", "processing: handler exceptions parked instead of retried", `${GW}/processing.ts`, ['outcome = { kind: "retry", code: "handler_error", delaySeconds: 60 };', 'outcome = { kind: "parked", code: "handler_error" };']),
  M("X1", "route: failed durable acceptance still acknowledged", "apps/web/src/app/api/front-desk/[token]/sms/route.ts", ["    if (!decision.ack) {", "    if (false as boolean) {"]),
  M("X2", "runtime: ingestion on by default", "apps/web/src/server/signal-ingest.ts", ['if (env.WOS_SIGNAL_INGEST !== "on") return { mode: "off" };', ""]),
  M("X3", "runtime: misconfiguration falls back to off (fail open)", "apps/web/src/server/signal-ingest.ts", ["catch { r = { mode: \"misconfigured\" }; }", "catch { r = { mode: \"off\" }; }"]),
  M("X4", "runtime: missing restricted connection treated as off", "apps/web/src/server/signal-ingest.ts", ['r = store ? { mode: "on", store, rings: loadSignalKeyrings(env) } : { mode: "misconfigured" };', 'r = store ? { mode: "on", store, rings: loadSignalKeyrings(env) } : { mode: "off" };']),
  M("X5", "route: ingestion runs BEFORE the existing STOP processing result is known (ack on ingestion alone)", "apps/web/src/app/api/front-desk/[token]/sms/route.ts", ['  if (!accepted) return new Response("opt-out not recorded", { status: 503,', '  if (false as boolean) return new Response("opt-out not recorded", { status: 503,']),
];

const TESTS = ["packages/db/test/proposed-0051-ingestion", "packages/db/test/p3-", "packages/core/test/signals-processing", "apps/web/test/signal-ingest-route", "apps/web/test/signal-ingest-runtime", "apps/web/test/stop-durability"];
function run(): { failed: boolean; tail: string } {
  try {
    execFileSync("npx", ["vitest", "run", ...TESTS, "--no-file-parallelism"], { cwd: ROOT, stdio: "pipe", timeout: 600_000 });
    return { failed: false, tail: "" };
  } catch (e) { return { failed: true, tail: String((e as { stdout?: Buffer }).stdout ?? "").split("\n").filter((l) => /×|FAIL|error TS/.test(l)).slice(0, 2).join(" | ").slice(0, 160) }; }
}

if (process.argv[1]?.endsWith("phase3-mutation.ts")) {
  const filter = process.argv[2] ?? "";
  // A kill only counts if the UNMUTATED tree passes the same test set; otherwise every mutation would look "killed" by an unrelated failure.
  const baseline = run();
  if (baseline.failed) { console.log(`BASELINE FAILED, results would be invalid: ${baseline.tail}`); process.exit(2); }
  console.log("baseline passed");
  let survived = 0, killed = 0, equivalent = 0, skipped = 0;
  for (const m of MUTATIONS.filter((x) => x.id.includes(filter) || x.what.includes(filter))) {
    const file = path.join(ROOT, m.file);
    const original = readFileSync(file, "utf8");
    let mutated = original, bad = false;
    for (const [find, replace] of m.edits) {
      const n = mutated.split(find).length - 1;
      if (n !== 1) { console.log(`${m.id}\tSKIPPED (find pattern occurs ${n}x)\t${m.what}`); skipped++; bad = true; break; }
      mutated = mutated.replace(find, () => replace);
    }
    if (bad) continue;
    try {
      writeFileSync(file, mutated);
      const r = run();
      if (r.failed) { killed++; console.log(`${m.id}\tKILLED\t${m.what}\t${r.tail}`); }
      else if (m.equivalent) { equivalent++; console.log(`${m.id}\tEQUIVALENT\t${m.what}\t${m.equivalent}`); }
      else { survived++; console.log(`${m.id}\tSURVIVED\t${m.what}`); }
    } finally { writeFileSync(file, original); }
  }
  console.log(`\nkilled=${killed} equivalent=${equivalent} survived=${survived} skipped=${skipped}`);
  process.exit(survived || skipped ? 1 : 0);
}
