/**
 * Phase 2 mutation runner (communication protection). Each mutation applies ONE deliberate defect to a source file, runs the
 * Phase 2 test set, and REQUIRES a failure; the file is always restored. EQUIVALENT mutations carry a written reason;
 * SKIPPED means the find pattern was not unique (never counted as killed). Run: npx tsx packages/core/scripts/comms-mutation.ts [filter]
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const C = "packages/core/src";
type Edit = [string, string];
interface Mutation { id: string; what: string; file: string; edits: Edit[]; equivalent?: string }
const M = (id: string, what: string, file: string, ...edits: Edit[]): Mutation => ({ id, what, file: `${C}/${file}.ts`, edits });

export const MUTATIONS: Mutation[] = [
  M("A1", "authorization: registry check removed (forged objects accepted)", "compliance/authorization", ['  if (!b) throw new AuthorizationInvalid("forged");\n', "  if (!b) return;\n"]),
  M("A2", "authorization: single-use not enforced", "compliance/authorization", ['  if (b.consumed) throw new AuthorizationInvalid("consumed");\n', ""]),
  M("A3", "authorization: tenant not compared", "compliance/authorization", ['  if (b.tenantId !== e.tenantId) throw new AuthorizationInvalid("tenant_mismatch");\n', ""]),
  M("A4", "authorization: channel not compared", "compliance/authorization", ['  if (b.channel !== e.channel) throw new AuthorizationInvalid("channel_mismatch");\n', ""]),
  M("A5", "authorization: recipient not compared", "compliance/authorization", ['  if (b.recipientKey !== e.recipientKey) throw new AuthorizationInvalid("recipient_mismatch");\n', ""]),
  M("A6", "authorization: purpose not compared (relabeling)", "compliance/authorization", ['  if (b.purpose !== e.purpose) throw new AuthorizationInvalid("purpose_mismatch");\n', ""]),
  M("A7", "authorization: message fingerprint not compared", "compliance/authorization", ['  if (b.messageFingerprint !== e.messageFingerprint) throw new AuthorizationInvalid("message_mismatch");\n', ""]),
  M("A8", "authorization: staleness not enforced", "compliance/authorization", ['  if (age > AUTHORIZATION_MAX_AGE_MS || age < -5_000) throw new AuthorizationInvalid("stale");\n', ""]),
  M("A9", "authorization: suppression state version not compared (reuse after STOP)", "compliance/authorization", ['  if (b.stateVersion !== e.stateVersion) throw new AuthorizationInvalid("state_changed");\n', ""]),
  M("A10", "authorization: unknown purposes accepted at issue", "compliance/authorization", ['  if (!ALL_PURPOSES.has(i.purpose)) throw new AuthorizationInvalid("purpose_mismatch");\n', ""]),
  { ...M("G1", "gateway: purpose allow-list not enforced at dispatch", "compliance/gateway", ['export async function dispatchCommunication<T>(r: GatewayRequest<T>): Promise<T> {\n  if (!ALL_PURPOSES.has(r.purpose)) throw new AuthorizationInvalid("purpose_mismatch");\n', "export async function dispatchCommunication<T>(r: GatewayRequest<T>): Promise<T> {\n"]), equivalent: "defense in depth: issueAuthorization (A10, killed) rejects the same unknown purposes on the same path before any send; each check masks the other" },
  M("G2", "gateway: dispatch claim removed (duplicates and uncertain attempts can be re-sent)", "compliance/gateway", ["  await beginDispatch(key); // throws DuplicateDispatch when an attempt is in flight / accepted / uncertain\n", ""]),
  { ...M("D1", "dispatch: accepted/uncertain attempts no longer block a second send", "compliance/dispatch-state", ["  if (BLOCKS_RETRY.has(eff) || [...existing].some((s) => BLOCKS_RETRY.has(s))) throw new DuplicateDispatch(eff);\n", ""]), equivalent: "the state rows are unique per event_id: the later put('dispatching') returns false and throws DuplicateDispatch (D2, killed) for every non-failed history" },
  M("D2", "dispatch: concurrent claim race not detected", "compliance/dispatch-state", ['  if (!(await put(key, "dispatching"))) throw new DuplicateDispatch("dispatching");\n', '  await put(key, "dispatching");\n']),
  M("D3", "dispatch: a definitive refusal row is never cleared (retry blocked forever)", "compliance/dispatch-state", ['  if (existing.has("failed")) await del(key, "failed"); // a deliberate retry after a definitive refusal\n', ""]),
  M("S1", "sendSmsGuarded: mandatory early suppression check removed", "speed/sms-registration", ["  await assertSmsNotSuppressed(tx, tenantId, msg.to);\n", ""]),
  M("S2", "gateway: suppression re-check at the dispatch boundary removed (preAuthorize only)", "compliance/gateway", ["    ({ normalized, stateVersion } = await checkSuppression(r.tx, r.tenantId, r.channel, r.recipient));", "    ({ normalized, stateVersion } = { normalized: r.recipient, stateVersion: 'x' });"]),
  M("S3", "authorizeOutbound: mandatory suppression check removed", "compliance/receipt", ['    await checkSuppression(tx, tenantId, intent.channel === "email" ? "email" : "sms", intent.recipient);', ""]),
  M("S4", "prepareCall: mandatory suppression check removed", "compliance/receipt", ['      await checkSuppression(tx, input.orgId, "sms", input.to);', ""]),
  M("S5", "inbox: dispatch-boundary recheck removed", "tools/inbox", ['            await checkSuppression(tx, ctx.tenantId, "email", recipient);', ""]),
  M("S6", "suppression: pending-STOP marker ignored", "compliance/suppression-gate", ["legacy = (await legacyPhoneSuppressed(tx, tenantId, raw)) || (await hasPendingStop(tenantId, normalized));", "legacy = await legacyPhoneSuppressed(tx, tenantId, raw);"]),
  M("S7", "suppression: invalid recipients not refused", "compliance/suppression-gate", ['  if (!normalized) throw new SuppressedRecipient("invalid_recipient");\n', ""]),
  M("S8", "suppression: ledger dual-read result ignored", "compliance/suppression-gate", ["    if (d.blocked) throw new SuppressedRecipient(", "    if (false as boolean) throw new SuppressedRecipient("]),
  M("L1", "ledger adapter: conflict not failing closed (ledger consent overrides legacy suppression)", "compliance/ledger-state", ["conflict: true", "conflict: false"]),
  M("L2", "ledger adapter: unreadable ledger fails open", "compliance/ledger-adapter", ['    if (!ring) return { blocked: true, reason: "ledger_unreadable", conflict: false };', '    if (!ring) return { blocked: false, reason: "inert", conflict: false };']),
  M("L3", "ledger adapter: voice keys omitted from lookup (phone STOP missed by voice)", "compliance/ledger-adapter", ['...contactKeysAllVersions(r, tenantId, "sms", c), ...contactKeysAllVersions(r, tenantId, "voice", c)', '...contactKeysAllVersions(r, tenantId, "sms", c)']),
  M("L4", "ledger adapter: only the active key version looked up (rotation bypass)", "compliance/ledger-adapter", ['return [...contactKeysAllVersions(r, tenantId, "sms", c), ...contactKeysAllVersions(r, tenantId, "voice", c)].map((k) => k.hmac);', 'return [contactKeyActive(r, tenantId, "sms", c), contactKeyActive(r, tenantId, "voice", c)].map((k) => k.hmac);']),
  M("O1", "STOP: failed durable write still acknowledged (accepted true)", "speed/missed-call", ["return { twiml: EMPTY_TWIML, result: null, accepted: false };\n    }\n  }", "return { twiml: EMPTY_TWIML, result: null, accepted: true };\n    }\n  }"]),
  M("O2", "STOP: write-ahead pending marker never written (claimed durable)", "speed/missed-call", ["    const writeAhead = await markPendingStop(ch.tenantId, phone).then(() => true, () => false);\n", "    const writeAhead = true;\n"]),
  M("O3a", "STOP via lead-ingest keyword: queued sends not cancelled", "speed/service", ['    await appendHistory(tx, tenantId, createdBy, "stop", phone, now, { via: "lead_ingest_keyword" });\n    await cancelQueuedForPhone(tx, tenantId, phone);\n', '    await appendHistory(tx, tenantId, createdBy, "stop", phone, now, { via: "lead_ingest_keyword" });\n']),
  M("O3b", "STOP via provider webhook: queued sends not cancelled", "speed/service", ['{ via: "twilio_webhook" });\n  await cancelQueuedForPhone(tx, tenantId, phone);\n', '{ via: "twilio_webhook" });\n']),
  M("O4", "STOP route: failure returns 200 instead of 503", "../../../apps/web/src/app/api/front-desk/[token]/sms/route", ['"opt-out not recorded", { status: 503', '"opt-out not recorded", { status: 200']),
  M("O5", "service: uncertain/duplicate dispatch releases the SMS claim", "speed/service", ["function keepsClaim(err: unknown): boolean { return err instanceof DispatchUncertain || err instanceof DuplicateDispatch; }", "function keepsClaim(err: unknown): boolean { return false; }"]),
  M("P1", "mail: unsubscribe header not required for commercial mail", "mail/dispatch", ['  if (COMMERCIAL.has(purpose) && !mail.headers?.["List-Unsubscribe"]) throw new MailBlocked("unsubscribe_required");\n', ""]),
  M("P2", "mail: platform relationship check removed", "mail/dispatch", ['  if (!(await relationshipHolds(purpose, to, ctx))) throw new MailBlocked("relationship_unverified");\n', ""]),
  M("H1", "outage: dispatch hold check removed from checkSuppression", "compliance/suppression-gate", ['    if (await dispatchHeld(tenantId)) throw new SuppressedRecipient("suppression_unreadable");\n', ""]),
  M("H2", "outage: failed write-ahead marker treated as success (no hold when both writes fail)", "speed/missed-call", ["markPendingStop(ch.tenantId, phone).then(() => true, () => false)", "markPendingStop(ch.tenantId, phone).then(() => true, () => true)"]),
  M("H3", "outage: tenant hold not engaged when STOP is unproven", "speed/missed-call", ['      if (!writeAhead) engageDispatchHold(ch.tenantId, "stop_unproven");', ""]),
  M("H4", "outage: unattributable STOP does not engage the global hold", "speed/missed-call", ['      engageDispatchHold(GLOBAL_HOLD, "stop_unattributed");', ""]),
  M("H5", "outage: hold release without a reconciliation attestation", "compliance/dispatch-hold", ['if (!attestation.reconciledBy || attestation.note.trim().length < 10 || Number.isNaN(attestation.providerLogReviewedThrough.getTime())) throw new Error("hold_release_requires_reconciliation_attestation");', ""]),
  M("C1", "consent: revoked records still count", "compliance/suppression-gate", ["      if (c.revokedAt) return false;\n", ""]),
  M("C2", "consent: expired records still count", "compliance/suppression-gate", ["      if (c.expiresAt && new Date(c.expiresAt).getTime() <= now.getTime()) return false;\n", ""]),
  M("C3", "gateway: recorded consent not required for commercial purposes", "compliance/gateway", ["COMMERCIAL_PURPOSES.has(r.purpose) && !(await recordedConsent(r.tx, r.tenantId, ch, normalized, r.purpose))", "false"]),
  M("C4", "gateway: relationship on record not required for customer-driven email", "compliance/gateway", ['ch === "email" && CUSTOMER_DRIVEN_PURPOSES.has(r.purpose) && !(await relationshipOnRecord(r.tx, r.tenantId, ch, normalized))', "false"]),
  M("F1", "classifier: 429 not recognised as rate limited", "compliance/provider-failure", ["    if (http === 429) return", "    if (http === -1) return"]),
  M("F2", "classifier: 5xx treated as a definitive refusal (blind retry of an uncertain send)", "compliance/provider-failure", ['return mk("provider_server_error", "unknown", false, false);', 'return mk("provider_server_error", "no", false, false);']),
  M("F3", "classifier: timeout treated as a definitive refusal", "compliance/provider-failure", ['if (name === "AbortError" || name === "TimeoutError" || /timeout|timed out|ETIMEDOUT|aborted/i.test(msg)) return mk("timeout", "unknown", false, false);', 'if (name === "AbortError" || name === "TimeoutError" || /timeout|timed out|ETIMEDOUT|aborted/i.test(msg)) return mk("timeout", "no", false, false);']),
  M("F4", "gateway: failures never recorded as uncertain", "compliance/gateway", ['cls.acceptance === "no" && (r.isDefinitiveRefusal ? r.isDefinitiveRefusal(e) : true)', "true"]),
  M("O1", "inbox: recipients locked in caller order (deadlock risk)", "tools/inbox", [".sort((x, y) => (foldEmail(x) ?? x).localeCompare(foldEmail(y) ?? y))", ""]),
  M("V1", "logger: third-party error text no longer withheld", "logger", ["SAFE_ERROR_NAMES.has(value.name) ?", "true ?"]),
  M("V2", "logger: free text no longer withheld in emitted lines", "logger", ['return SAFE_TOKEN.test(value) ||', "return true ||"]),
  { ...M("P3", "mail: invalid recipient not refused (customer mail)", "mail/dispatch", ['  if (!foldEmail(mail.to)) throw new MailBlocked("invalid_recipient");\n', ""]), equivalent: "checkSuppression in the gateway rejects the same unparseable address with the same reason (invalid_recipient); the early check only avoids a lock" },
];

function run(): { failed: boolean; tail: string } {
  try {
    execFileSync("npx", ["vitest", "run", "packages/core/test/comms-", "packages/core/test/inbox.test.ts", "apps/web/test/stop-durability.test.ts", "apps/web/test/outage-protection.test.ts", "--no-file-parallelism"], { cwd: ROOT, stdio: "pipe", timeout: 400_000 });
    return { failed: false, tail: "" };
  } catch (e) { return { failed: true, tail: String((e as { stdout?: Buffer }).stdout ?? "").split("\n").filter((l) => /×|FAIL|error TS/.test(l)).slice(0, 2).join(" | ").slice(0, 160) }; }
}

if (process.argv[1]?.endsWith("comms-mutation.ts")) {
  const filter = process.argv[2] ?? "";
  const baseline = run(); // a kill only counts if the UNMUTATED tree passes the same test set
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
