/**
 * Phase 4 mutation runner (customer identity resolution). Each mutation applies ONE deliberate defect to a source or proposed-SQL file, runs the Phase 4
 * test set, and REQUIRES a failure; the file is always restored. EQUIVALENT mutations carry a written reason; SKIPPED means the find pattern was not unique
 * (never counted as killed). The unmutated tree must pass first (baseline guard). Sequential only: never run two mutation processes at once.
 * Run: npx tsx packages/core/scripts/phase4-mutation.ts [filter]
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");
type Edit = [string, string];
interface Mutation { id: string; what: string; file: string; edits: Edit[]; equivalent?: string }
const M = (id: string, what: string, file: string, ...edits: Edit[]): Mutation => ({ id, what, file, edits });
const SQL = "packages/db/proposed/0052_identity_resolution.sql";
const REV = "packages/core/src/identity/review-service.ts";
const RES = "packages/core/src/identity/resolver.ts", OPP = "packages/core/src/identity/opportunity.ts", WRK = "packages/core/src/identity/worker.ts";

export const MUTATIONS: Mutation[] = [
  // ---- database (proposed 0052) ----
  M("S1", "SQL: an event before the relationship began still matches (not_yet ignored)", SQL, ["WHEN p_from > p_at THEN 'not_yet'", "WHEN false THEN 'not_yet'"]),
  M("S2", "SQL: ended relationships still count as current (historical ownership ignored)", SQL, ["WHEN p_to IS NOT NULL AND p_to <= p_at THEN 'ended'", "WHEN false THEN 'ended'"]),
  { ...M("S3", "SQL: authenticity does not require provider verification status", SQL, ["SELECT p_status = 'verified' AND p_source IN", "SELECT p_source IN"]), equivalent: "defense in depth: the 0049 source contract CHECK only allows verification_status = 'unverified' for web_form/front_desk, which are not in the authentic-source list, so no storable row distinguishes the two forms" },
  M("S4", "SQL: a web form counts as an authentic source", SQL, ["'mailbox_sync', 'signed_webhook')", "'mailbox_sync', 'signed_webhook', 'web_form')"]),
  M("S5", "SQL: an observed/imported relationship counts as verified", SQL, ["SELECT p_basis IN ('contact_confirmation', 'staff_confirmed')\n$$", "SELECT p_basis IN ('contact_confirmation', 'staff_confirmed', 'observed', 'crm_import')\n$$"]),
  { ...M("S6", "SQL: staff_confirmed basis can be registered through the registry function", SQL, ["IF p_basis = 'staff_confirmed' OR (p_basis = 'contact_confirmation' AND NOT is_worker)", "IF (p_basis = 'contact_confirmation' AND NOT is_worker)"]), equivalent: "defense in depth: the same condition also requires p_basis IN (observed, crm_import, contact_confirmation), which already rejects staff_confirmed" },
  M("S7", "SQL: a non-worker (app) caller can register contact_confirmation", SQL, ["OR (p_basis = 'contact_confirmation' AND NOT is_worker) OR p_basis NOT IN", "OR p_basis NOT IN"]),
  M("S8", "SQL: relationship start in the future accepted", SQL, ["IF p_valid_from > clock_timestamp() + interval '5 minutes' THEN RAISE EXCEPTION 'a relationship cannot start in the future'; END IF;", ""]),
  M("S9", "SQL: commit does not enforce lease expiry", SQL, ["AND s.lease_token = p_token AND s.lease_expires_at > clock_timestamp() FOR UPDATE;\n  IF NOT FOUND THEN RAISE EXCEPTION 'stale_lease' USING ERRCODE = 'SG001'; END IF;", "AND s.lease_token = p_token FOR UPDATE;\n  IF NOT FOUND THEN RAISE EXCEPTION 'stale_lease' USING ERRCODE = 'SG001'; END IF;"]),
  M("S10", "SQL: commit does not check the lease token (any worker may commit)", SQL, ["AND s.status = 'leased' AND s.lease_token = p_token AND s.lease_expires_at > clock_timestamp() FOR UPDATE;", "AND s.status = 'leased' AND s.lease_expires_at > clock_timestamp() FOR UPDATE;"]),
  M("S11", "SQL: outcome parity check removed (a stale-snapshot decision is recorded)", SQL, ["IF p_outcome <> expected THEN RAISE EXCEPTION 'evidence_changed' USING ERRCODE = 'SG002'; END IF;", ""]),
  M("S12", "SQL: verified match does not require an authentic event", SQL, ["WHEN nverified = 1 AND identity_event_is_authentic(ev.source_system, ev.verification_status) THEN 'verified_match'", "WHEN nverified = 1 THEN 'verified_match'"]),
  M("S13", "SQL: selected prospect need not be the only current subject", SQL, ["              AND subjects = ARRAY[p_selected_prospect] AND (ev.prospect_id IS NULL", "              AND (ev.prospect_id IS NULL"]),
  M("S14", "SQL: commit does not consume the lease (token can commit twice)", SQL, ["status = 'completed', failure_code = NULL, lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL, updated_at = clock_timestamp()\n   WHERE s.tenant_id = p_tenant AND s.event_id = p_event AND s.lease_token = p_token;", "status = 'completed', failure_code = NULL, updated_at = clock_timestamp()\n   WHERE s.tenant_id = p_tenant AND s.event_id = p_event AND s.lease_token = p_token;"]),
  M("S15", "SQL: review decision open to any organization member", SQL, ["AND m.role IN ('owner', 'admin')) THEN", "AND m.role IN ('owner', 'admin', 'member')) THEN"]),
  M("S16", "SQL: review may confirm a prospect that is not a candidate of the case", SQL, [" OR NOT (p_prospect = ANY (c.candidate_ids))) THEN RAISE EXCEPTION 'the chosen prospect is not a candidate of this case'", ") THEN RAISE EXCEPTION 'the chosen prospect is not a candidate of this case'"]),
  M("S17", "SQL: staff confirmation recorded under the provider-verified basis", SQL, ["ev.contact_key_hmac, ev.contact_key_version, 'staff_confirmed', 'staff:case:'", "ev.contact_key_hmac, ev.contact_key_version, 'contact_confirmation', 'staff:case:'"]),
  M("S18", "SQL: worker keeps UPDATE on the event's prospect link columns", SQL, ["REVOKE UPDATE (prospect_id, prospect_link_basis) ON lead_signal_events FROM wos_signal_worker;", ""]),
  { ...M("S19", "SQL: erasure redaction callable by a non-owner", SQL, ["IF NOT signal_caller_is_owner() THEN RAISE EXCEPTION 'owner only'", "IF false THEN RAISE EXCEPTION 'owner only'"]), equivalent: "defense in depth: EXECUTE on identity_redact_subject is revoked from PUBLIC and granted to no application role, so a non-owner is refused with permission denied before the body runs (tested); the in-body check guards only a future mis-grant" },
  M("S20", "SQL: decisions ledger not FORCE row-level security", SQL, ["ALTER TABLE identity_resolution_decisions ENABLE ROW LEVEL SECURITY;   ALTER TABLE identity_resolution_decisions FORCE ROW LEVEL SECURITY;", "ALTER TABLE identity_resolution_decisions ENABLE ROW LEVEL SECURITY;"]),
  M("S21", "SQL: ledger DELETE allowed", SQL, ["IF pg_trigger_depth() <= 1 OR EXISTS (SELECT 1 FROM organizations WHERE id = OLD.tenant_id) THEN", "IF false THEN"]),
  M("S22", "SQL: ledger update allowed without the audited redaction marker", SQL, ["IF current_setting('wos.identity_redaction', true) = 'on'\n     AND NEW.redacted_at", "IF true\n     AND NEW.redacted_at"]),
  M("S23", "SQL: a non-verified match may select a relationship", SQL, ["ELSIF p_selected_prospect IS NOT NULL OR p_selected_key IS NOT NULL THEN\n    RAISE EXCEPTION 'only a verified match may select a relationship';", "ELSIF false THEN\n    RAISE EXCEPTION 'only a verified match may select a relationship';"]),
  M("S24", "SQL: contact-key advisory lock removed from the worker commit", SQL, ["IF ev.contact_key_hmac IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('identity_key:' || p_tenant::text || ':' || ev.contact_channel || ':' || ev.contact_key_hmac, 0)); END IF;", ""]),
  // ---- resolver ----
  M("R1", "resolver: an observed relationship counts as verified", RES, ['["contact_confirmation", "staff_confirmed"] as const', '["contact_confirmation", "staff_confirmed", "observed"] as const']),
  M("R2", "resolver: unauthenticated events can verify identity", RES, ['if (!facts.authentic) return done({ outcome: "candidate_match"', 'if (false as boolean) return done({ outcome: "candidate_match"']),
  M("R3", "resolver: ended relationships are treated as current", RES, ['c.intervalState === "current" && !c.rejected)', 'c.intervalState !== "not_yet" && !c.rejected)']),
  M("R4", "resolver: staff rejections ignored", RES, ['c.intervalState === "current" && !c.rejected)', 'c.intervalState === "current")']),
  M("R5", "resolver: two verified subjects are merely ambiguous (conflict lost)", RES, ["const conflicting = verifiedSubjects.size > 1;", "const conflicting = false as boolean;"]),
  M("R6", "resolver: two subjects tolerated (first wins)", RES, ["if (subjects.length > 1) {", "if (subjects.length > 2) {"]),
  M("R7", "resolver: ambiguous result needs no human review", RES, ['conflictReason: conflicting ? "conflicting_verified" : "multiple_subjects", reviewRequired: true });', 'conflictReason: conflicting ? "conflicting_verified" : "multiple_subjects", reviewRequired: false });']),
  M("R8", "resolver: missing contact key not invalid", RES, ["if (!facts.hasContactKey) return done(", "if (false as boolean) return done("]),
  M("R9", "resolver: suppression overlay label dropped", RES, ['...(facts.suppression === "suppressed" ? ["suppressed_contact"] : [])', "...([] as string[])"]),
  M("R10", "resolver: candidate order no longer canonical", RES, ["const sorted = [...candidates].sort(byKey);", "const sorted = [...candidates];"]),
  // ---- opportunity association ----
  M("O1", "opportunity: unknown suppression no longer blocks follow-up", OPP, ['const followUpBlocked = resolution.suppression !== "none";', 'const followUpBlocked = resolution.suppression === "suppressed";']),
  M("O2", "opportunity: association attempted for unverified resolutions", OPP, ["if (!mayAssociate(resolution)) return", "if (false as boolean) return"]),
  M("O3", "opportunity: several open opportunities, the first is picked", OPP, ['return { opportunityId: null, disposition: "multiple_open"', 'return { opportunityId: open[0]!.id, disposition: "multiple_open"']),
  M("O4", "opportunity: a closed opportunity is reopened/selected", OPP, ['return { opportunityId: null, disposition: "closed_not_reopened"', 'return { opportunityId: opportunities[0]!.id, disposition: "closed_not_reopened"']),
  M("O5", "opportunity: disqualified opportunities counted as open", OPP, ['const open = opportunities.filter((o) => o.stage !== "disqualified");', "const open = [...opportunities];"]),
  // ---- worker ----
  M("W1", "worker: a lost lease is retried instead of abandoned", WRK, ['if (code === "stale_lease") return { kind: "lease_lost" };', 'if (code === "stale_lease") return { kind: "retry", code: "stale_lease", delaySeconds: 1 };']),
  M("W2", "worker: suppression defaults to none when unobserved", WRK, ['let suppression: Suppression = "unknown";', 'let suppression: Suppression = "none";']),
  M("W3", "worker: a failing suppression observation is treated as none", WRK, ['catch { suppression = "unknown"; }', 'catch { suppression = "none"; }']),
  M("W4", "worker: evidence_changed parks the event instead of re-resolving", WRK, ['if (code === "evidence_changed") return { kind: "retry", code: "evidence_changed", delaySeconds: 5 };', 'if (code === "evidence_changed") return { kind: "parked", code: "evidence_changed" };']),
  M("W5", "worker: deadlock/serialization parked instead of retried", WRK, ['if (code === "deadlock" || code === "serialization") return { kind: "retry", code, delaySeconds: 2 };', 'if (code === "deadlock" || code === "serialization") return { kind: "parked", code };']),
  M("W6", "queue: a committed outcome is finished again (double completion)", "packages/core/src/signals/gateway/processing.ts", ['if (outcome.kind === "committed") { out.completed++; continue; }', 'if (outcome.kind === "committed") { out.completed++; }']),
  M("W7", "queue: a lost lease counted as completed", "packages/core/src/signals/gateway/processing.ts", ['if (outcome.kind === "lease_lost") { out.leaseLost++; continue; }', 'if (outcome.kind === "lease_lost") { out.completed++; continue; }']),
  // ---- review service ----
  M("V1", "review service: a one-character reason accepted", REV, [".min(5, \"Give a short reason (at least 5 characters).\")", ".min(1, \"Give a short reason (at least 5 characters).\")"]),
  M("V2", "review service: unknown input keys tolerated", REV, ["}).strict();", "});"]),
  M("V3", "review service: a confirm without a chosen customer accepted", REV, ['if (d.decision !== "leave_unresolved" && !d.prospectId) throw', 'if (false as boolean) throw']),
  M("V4", "review service: a contact-confirmed web form shown as provider-verified", REV, ['&& row.source_system !== "web_form"', ""]),
  M("V5", "review service: not-installed schema attempts the decision anyway", REV, ['if (!(await installed(tx))) throw new AppError("CONFLICT"', 'if (false as boolean) throw new AppError("CONFLICT"']),
  { ...M("V6", "review service: decision API open to non-managers", REV, ['MANAGERS, "identity.review.decide"', 'STAFF, "identity.review.decide"']), equivalent: "defense in depth: identity_review_decide re-checks owner/admin membership in the database and refuses a member (tested through applyDecision as u_member); the service-level role gate adds the denied-action audit entry and a uniform NOT_FOUND for non-members" },
  // ---- Phase 5 §4 closure ----
  M("S25", "SQL: redaction marker alone (session setting) authorizes a ledger change", SQL, ["     AND current_user = (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = to_regprocedure('public.identity_redact_subject(uuid,uuid,text)'))\n", ""]),
  M("V7", "review service: Scout entitlement check removed from the decision path", REV, ['    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "identity.review.decide");\n', ""]),
  M("V8", "review service: Scout entitlement check removed from the case list", REV, ['    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "identity.review.list");   // same plan gate as every other Scout surface\n', ""]),
];

const TESTS = ["packages/db/test/p4-", "packages/db/test/p5-security", "packages/core/test/identity-resolver", "apps/web/test/scout-api"];
function run(): { failed: boolean; tail: string } {
  try {
    execFileSync("npx", ["vitest", "run", ...TESTS, "--no-file-parallelism"], { cwd: ROOT, stdio: "pipe", timeout: 600_000 });
    return { failed: false, tail: "" };
  } catch (e) { return { failed: true, tail: String((e as { stdout?: Buffer }).stdout ?? "").split("\n").filter((l) => /×|FAIL|error TS/.test(l)).slice(0, 2).join(" | ").slice(0, 160) }; }
}

if (process.argv[1]?.endsWith("phase4-mutation.ts")) {
  const filter = process.argv[2] ?? "";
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
    const restore = () => { try { writeFileSync(file, original); } catch { /* best effort */ } };
    process.once("SIGINT", () => { restore(); process.exit(130); }); process.once("SIGTERM", () => { restore(); process.exit(143); });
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
