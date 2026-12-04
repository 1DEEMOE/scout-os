/**
 * Mutation runner for the Phase 1 signal verification library. Each mutation applies one deliberate defect to a source
 * file, runs the signals tests (and the database contract parity test), and REQUIRES the run to fail; the file is always
 * restored. A surviving mutation means a critical condition is not actually pinned by a test.
 * Run: npx tsx packages/core/scripts/signals-mutation.ts [filterSubstring]
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const V = "packages/core/src/signals/verification";
type Edit = [find: string, replace: string];
interface Mutation { id: string; what: string; file: string; edits: Edit[]; equivalent?: string }
const M = (id: string, what: string, file: string, ...edits: Edit[]): Mutation => ({ id, what, file: `${V}/${file}.ts`, edits });

export const MUTATIONS: Mutation[] = [
  M("C1", "timing-safe comparison always true", "crypto", ["return timingSafeEqual(a, b);", "return true;"]),
  M("C2", "length check removed from comparison", "crypto", ["  if (a.length !== b.length) return false;\n", ""]),
  M("C3", "SecretKey.toJSON leaks key bytes", "crypto", ['toJSON(): string { return "[SecretKey]"; }', 'toJSON(): string { return keyBytes.get(this)!.toString("hex"); }']),
  M("C4", "hex decoding accepts uppercase", "crypto", ["!/^[0-9a-f]+$/.test(s)", "!/^[0-9a-fA-F]+$/.test(s)"]),
  M("C5", "length-prefix replaced by delimiter (ambiguous encoding)", "crypto", ["chunks.push(len, b);", "chunks.push(b, Buffer.from('|'));"]),
  M("T1", "twilio: signature mismatch not rejected", "twilio", ['  if (!match) return reject("signature_mismatch");\n', ""]),
  M("T2", "twilio: missing signature not detected", "twilio", ['  if (i.signatureHeader === undefined || i.signatureHeader === null || i.signatureHeader === "") return reject("missing_signature");\n', ""]),
  M("T3", "twilio: content type not enforced", "twilio", ['  if (!isFormContentType(i.contentType)) return reject("unsupported_content_type");\n', ""]),
  M("T4", "twilio: duplicate parameters accepted", "twilio", ["if (all.length !== 1)", "if (all.length < 1)"]),
  M("T5", "twilio: raw string URL accepted (not configured/trusted)", "twilio", ['  if (!(i.url instanceof TrustedPublicUrl)) return reject("untrusted_url");\n', ""]),
  M("T6", "twilio: any signature accepted as the first candidate (match=true)", "twilio", ["let match = false;", "let match = true;"]),
  M("TE1", "twilio events: account mismatch not rejected", "twilio-events", ['  if (v.params.AccountSid !== i.expectedAccountSid) return reject("endpoint_mismatch");\n', ""]),
  M("TE2", "twilio events: called-number mismatch not rejected", "twilio-events", ["if (to.value !== i.expectedTo.value) return reject(\"endpoint_mismatch\");", ""]),
  M("TE3", "twilio events: trusted-kind check removed (a webhook proof would be read as a twilio request)", "twilio-events", ['  requireTrusted(v, ["twilio_verified"]);\n', ""]),
  M("W1", "webhook: timestamp window not enforced", "webhook", ['  if (Math.abs(i.now.getTime() - sentMs) > tol * 1000) return reject("timestamp_outside_window");\n', ""]),
  M("W2", "webhook: endpoint id removed from key and signed string", "webhook", ['["webhook-v1", endpointId]', '["webhook-v1"]'], ['["wos-webhook-v1", endpointId, method.toUpperCase()', '["wos-webhook-v1", method.toUpperCase()']),
  M("W3", "webhook: ambiguous (non 10-digit) timestamps accepted", "webhook", ["!/^[0-9]{10}$/.test(i.timestampHeader)", "!/^[0-9]+$/.test(i.timestampHeader)"]),
  M("W4", "webhook: body not bound to the signature", "webhook", ['timestamp, sha256Hex(body))).toString("hex")', 'timestamp, "")).toString("hex")'], ["webhookSignedString(ep.id, i.method, ep.path, i.timestampHeader, bodyHash)", 'webhookSignedString(ep.id, i.method, ep.path, i.timestampHeader, "")']),
  M("W5", "webhook: signature mismatch accepted", "webhook", ["let match = false;\n  for (const s of ep.secrets)", "let match = true;\n  for (const s of ep.secrets)"]),
  M("K1", "contact key: tenant removed from derivation", "contact-key", ['const sub = deriveSubkey(ring, "contact", version, [tenantId, channel]);', 'const sub = deriveSubkey(ring, "contact", version, [channel]);']),
  M("K2", "contact key: channel removed from derivation and message", "contact-key", ['const sub = deriveSubkey(ring, "contact", version, [tenantId, channel]);', 'const sub = deriveSubkey(ring, "contact", version, [tenantId]);'], ["lengthPrefixed([channel, contact.kind, contact.value])", "lengthPrefixed([contact.kind, contact.value])"]),
  M("K3", "contact key: version removed from derivation", "contact-key", ["`v${assertKeyVersion(version)}`", '"v"']),
  M("K4", "replay id derived under the contact purpose", "contact-key", ['deriveSubkey(ring, "replay", version, [tenantId])', 'deriveSubkey(ring, "contact", version, [tenantId])']),
  M("K5", "channel/contact kind mismatch allowed", "contact-key", ['  if ((channel === "email") !== (contact.kind === "email")) return reject("channel_contact_mismatch");\n  const sub = deriveSubkey(ring, "contact"', '  const sub = deriveSubkey(ring, "contact"']),
  M("EM7", "candidate key: channel/contact kind mismatch allowed", "contact-key", ['  if ((channel === "email") !== (contact.kind === "email")) return reject("channel_contact_mismatch");\n  const sub = deriveSubkey(ring, "candidate"', '  const sub = deriveSubkey(ring, "candidate"']),
  M("K6", "raw (un-normalized) contact object accepted", "contact-key", ['  if (!isCanonicalContact(contact)) return reject("invalid_key_material");\n  // email channel', '  // email channel']),
  M("N1", "email: plus-addressing stripped", "normalize", ['const local = s.slice(0, at); // case preserved (strict identity form)', 'const local = s.slice(0, at).replace(/\\+.*$/, "");']),
  M("N2", "phone: national numbers accepted without a region", "normalize", ['  if (opts.defaultRegion !== "US") return reject("ambiguous_phone");\n', ""]),
  M("N3", "email: local part lower-cased in the STRICT identity form", "normalize", ['const local = s.slice(0, at); // case preserved (strict identity form)', 'const local = s.slice(0, at).toLowerCase();']),
  M("N4", "phone: NANP validity not enforced", "normalize", ["return ten.slice(1, 3) !== \"11\" && ten.slice(4, 6) !== \"11\";", "return true;"]),
  M("Z1", "canonical: ordered arrays silently sorted", "canonical", ['    return `[${parts.join(",")}]`;', '    return `[${parts.sort().join(",")}]`;']),
  M("Z2", "canonical: undefined treated as null", "canonical", ['case "undefined": return reject("ambiguous_value");', 'case "undefined": return "null";']),
  M("Z3", "canonical: non-NFC strings accepted", "canonical", ['  if (s !== s.normalize("NFC")) return reject("ambiguous_value");\n', ""]),
  M("Z4", "canonical: object keys not sorted", "canonical", ["  keys.sort(bytesCmp);\n", ""]),
  M("Z5", "canonical: set duplicates accepted", "canonical", ['if (parts[i] === parts[i - 1]) return reject("ambiguous_value");', ""]),
  M("Z6", "canonical: decimal rounding allowed (extra digits truncated)", "canonical", ['if (fp.length > scale) return reject("ambiguous_value"); // would need rounding', ""]),
  M("F1", "fingerprint: evaluation time omitted", "fingerprint", ["asOf: ts(i.asOf),", ""]),
  M("F2", "fingerprint: suppression state omitted", "fingerprint", ["    suppression: perChannel(i.suppression, [\"none\", \"suppressed\", \"unknown\"] as const),\n", ""]),
  M("F3", "fingerprint: excluded events omitted", "fingerprint", ["      excluded: CanonSet.of(exc.map((e) => ({ id: token(e.id), reason: token(e.reason) }))),\n", ""]),
  M("F4", "fingerprint: sequences accepted as attribute values", "fingerprint", ['    if (v !== null && typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") return bad(); // scalars only: no sequences or nested objects\n', ""]),
  M("F5", "fingerprint: raw contact-like strings accepted", "fingerprint", ['(!isCleanText(v) || v.length > 200)', "v.length > 200"]),
  M("F6", "fingerprint: config hash not part of the input", "fingerprint", ["configHash: i.model.configHash }", "}"]),
  M("F7", "fingerprint: priorDims null collapsed to absent", "fingerprint", ["if (i.priorDims !== undefined) out.priorDims", "if (i.priorDims) out.priorDims"]),
  M("E1", "contracts: form events marked verified", "contracts", ['status: "unverified", method: "tenant_form_token", occurrence: i.occurrence, contact', 'status: "verified", method: "contact_confirmation", occurrence: i.occurrence, contact']),
  M("E2", "contracts: client trust claims ignored", "contracts", ['for (const k of Object.keys(claims)) if (TRUST_FIELDS.has(k.toLowerCase().replace(/[\\s-]+/g, "_"))) return reject("client_claimed_trust_field");', ""]),
  M("E3", "contracts: verification method not validated against the source", "contracts", ['  if (!c.verifications.some((v) => v.status === status && v.method === method)) return reject("unsupported_verification");\n', ""]),
  M("E4", "contracts: kind not validated against the source", "contracts", ['  if (!(EVENT_KINDS as readonly string[]).includes(kind) || !c.kinds.includes(kind as EventKind)) return reject("unsupported_kind");\n', ""]),
  M("E5", "contracts: untrusted verification proof accepted", "contracts", ['  requireTrusted(i.proof, ["twilio_verified", "webhook_verified"]);\n', ""]),
  M("E6", "contracts: communication marked authorized", "contracts", ['communication: Object.freeze({ state: "not_evaluated" as const, authorizes: false as const })', 'communication: Object.freeze({ state: "not_evaluated" as const, authorizes: true as unknown as false })']),
  M("E7", "contracts: identity candidate reported as verified relationship", "contracts", ["verifiedIdentityRelationship: false as const })", "verifiedIdentityRelationship: true as unknown as false })"]),
  M("E8", "contracts: app_user rows allowed for any source", "contracts", ['if (e.sourceSystem !== "web_form" || e.verification.status !== "unverified") return reject("unsupported_source");', ""]),
  M("E9", "contracts: forms accepted with an authoritative/reconciled time", "contracts", ['  if (i.occurrence.provenance !== "server_receipt" || i.occurrence.mode !== "live") return reject("unknown_occurrence_time"); // forms have no authoritative time\n', ""]),
  M("E10", "contracts: source_ref requirement dropped", "contracts", ["(required && s === \"\")", "false"]),
  M("L1", "classification: inbound call treated as an explicit request", "classification", ['case "inbound_call": case "missed_call": case "callback_after_missed": case "inbound_message": case "reply": return ACTIVITY;', 'case "inbound_call": return REQUEST(verified);\n    case "missed_call": case "callback_after_missed": case "inbound_message": case "reply": return ACTIVITY;']),
  M("L2", "classification: positive response eligible when unverified", "classification", ["intentEligible: verified, strength", "intentEligible: true, strength"]),
  M("L3", "classification: suppression feeds intent", "classification", ['case "unsubscribe": case "do_not_contact": return { class: "suppression", intentEligible: false, strength: "none", feeds: feeds(false, false, false, true)', 'case "unsubscribe": case "do_not_contact": return { class: "suppression", intentEligible: false, strength: "none", feeds: feeds(true, false, false, true)']),
  M("L4", "classification: unverified request reported as strong", "classification", ['strength: verified ? "strong" : "possible", feeds: feeds(true, true, false, false)', 'strength: "strong", feeds: feeds(true, true, false, false)']),
  M("S1", "timestamps: client time used as occurrence time", "timestamps", ["occurredAt: new Date(i.receivedAt.getTime()), receivedAt: new Date(i.receivedAt.getTime()), mode: i.mode, clientTimeIgnored, provenance: \"server_receipt\" as const", "occurredAt: new Date((i.clientTime ?? i.receivedAt).getTime()), receivedAt: new Date(i.receivedAt.getTime()), mode: i.mode, clientTimeIgnored, provenance: \"server_receipt\" as const"]),
  M("S2", "timestamps: unknown time allowed for intent kinds", "timestamps", ['  if (i.intentCapable) return reject("unknown_occurrence_time");\n', ""]),
  M("S3", "timestamps: future-dated provider time accepted", "timestamps", ['    if (i.authority.time.getTime() > i.receivedAt.getTime() + FUTURE_SKEW_MS) return reject("timestamp_in_future");\n', ""]),
  M("S4", "timestamps: server receipt eligible for fresh intent in every mode", "timestamps", ['case "server_receipt": case "untrusted_client": case "unknown": return false;', 'case "server_receipt": return true;\n    case "untrusted_client": case "unknown": return false;']),
  M("S5", "timestamps: untrusted authority proof accepted", "timestamps", ['    requireTrusted(i.authority.proof, ["twilio_verified", "webhook_verified"]);\n', ""]),
  M("S6", "timestamps: stale live deliveries accepted", "timestamps", ['if (i.mode === "live" && i.receivedAt.getTime() - i.authority.time.getTime() > tol) return reject("stale_live_delivery");', ""]),
  M("S7", "duplicates: conflicting kind ignored", "timestamps", ['  if (a.kind !== b.kind) return "conflict";\n', ""]),
  M("S8", "duplicates: receipt-time attested comparison removed", "timestamps", ['if (a.attestedOccurredAtMs !== null && b.attestedOccurredAtMs !== null && a.attestedOccurredAtMs !== b.attestedOccurredAtMs) return "conflict";', ""]),
  M("R1", "trust registry: unregistered values pass the registry lookup", "trust", ['  if (rec === undefined || !kinds.includes(rec.kind)) return reject("not_a_trusted_result");\n', ""]),
  // ---- Phase 1 closure (P0-1 timestamp authority) ----
  M("TA1", "timestamps: receipt time eligible for fresh intent in live mode", "timestamps", ['case "server_receipt": case "untrusted_client": case "unknown": return false;', 'case "server_receipt": return _mode === "live";\n    case "untrusted_client": case "unknown": return false;']),
  M("TA2", "timestamps: live server-receipt decision flagged fresh-eligible", "timestamps", ['clientTimeIgnored, provenance: "server_receipt" as const, freshIntentEligible: false }', 'clientTimeIgnored, provenance: "server_receipt" as const, freshIntentEligible: true }']),
  { ...M("TA3", "contracts: verified-fresh ignores verification status", "contracts", ['cls.intentEligible && a.status === "verified" && timeAuthoritative', "cls.intentEligible && timeAuthoritative"]), equivalent: "unverified status is produced only by buildFormEvent, which rejects every occurrence whose provenance is not server_receipt, and server_receipt is never time-authoritative; so status==='unverified' already implies timeAuthoritative===false (defence in depth)" },
  M("TA4", "contracts: strength not capped without verified-fresh", "contracts", ['cls.strength === "strong" ? "possible" as const : cls.strength', "cls.strength"]),
  M("TA5", "contracts: occurrence trust not required by any builder", "contracts", ['requireTrusted(a.occurrence, ["occurrence"]);', ""], ['requireTrusted(i.occurrence, ["occurrence"]);\n  const c =', "const c ="], ['requireTrusted(i.occurrence, ["occurrence"]);\n  if (i.occurrence.provenance', "if (i.occurrence.provenance"]),
  M("TA6", "timestamps: untrusted-client time eligible", "timestamps", ['case "server_receipt": case "untrusted_client": case "unknown": return false;', 'case "server_receipt": case "unknown": return false;\n    case "untrusted_client": return true;']),
  // ---- P0-2 trusted-result immutability ----
  M("TI1", "trust: snapshot comparison removed from requireTrusted", "trust", ['  if (now !== rec.snapshot) return reject("trusted_result_modified");\n', ""]),
  M("TI2", "trust: kind tag not enforced", "trust", ['  if (rec === undefined || !kinds.includes(rec.kind)) return reject("not_a_trusted_result");\n', '  if (rec === undefined) return reject("not_a_trusted_result");\n']),
  M("TI3", "trust: nested objects not deep-frozen", "trust", ["    if (d && \"value\" in d) deepFreeze(d.value, depth + 1);\n", ""]),
  M("TI4", "trust: Date value not part of the snapshot", "trust", ["`D:${Date.prototype.getTime.call(o)}:", "`D:0:"]),
  M("TI5", "trust: isTrusted skips the integrity comparison", "trust", ["try { return snap(x, 0, new Set()) === rec.snapshot; } catch { return false; }", "return true;"]),
  M("TI6", "contracts: insert row exposes the event's live Date", "contracts", ["occurred_at: new Date(e.occurredAt.getTime())", "occurred_at: e.occurredAt"]),
  M("TI7", "contracts: event shares Date objects with its occurrence", "contracts", ["occurredAt: new Date(a.occurrence.occurredAt.getTime()), receivedAt: new Date(a.occurrence.receivedAt.getTime()),", "occurredAt: a.occurrence.occurredAt, receivedAt: a.occurrence.receivedAt,"]),
  M("TI8", "trust: Date own-property shadowing not detected", "trust", ["${Object.getOwnPropertyNames(o).length}:", "0:"]),
  M("TI9", "trust: prototype swap on nested Date not detected", "trust", ['${Object.getPrototypeOf(o) === Date.prototype ? "p" : "x"}', "p"]),
  M("TI10", "timestamps: occurrence not registered as trusted (hand-built occurrences pass as-is)", "timestamps", ['freshIntentEligible: false }, "occurrence");\n  }', 'freshIntentEligible: false });\n  }']),
  // ---- P1-1 email policy ----
  M("EM1", "candidate form does not fold the local part", "normalize", ["`${c.value.slice(0, at).toLowerCase()}${c.value.slice(at)}`", "c.value"]),
  M("EM2", "candidate key derived under the contact purpose (spaces collide)", "contact-key", ['deriveSubkey(ring, "candidate", version, [tenantId, channel])', 'deriveSubkey(ring, "contact", version, [tenantId, channel])']),
  M("EM3", "suppression omits the case-folded keys", "contact-key", ["folded: candidateKeysAllVersions(ring, tenantId, channel, contact) }", "folded: [] }"]),
  M("EM4", "candidate key claims an established identity", "contact-key", ["identityEstablished: false as const })", "identityEstablished: true as never })"]),
  M("EM5", "candidate key not tenant-scoped", "contact-key", ['deriveSubkey(ring, "candidate", version, [tenantId, channel])', 'deriveSubkey(ring, "candidate", version, [channel])']),
  M("EM6", "strict email accepts uppercase local part only via lowering inside contactKey (value lowered at key time)", "contact-key", ["lengthPrefixed([channel, contact.kind, contact.value])", "lengthPrefixed([channel, contact.kind, contact.value.toLowerCase()])"]),
  // ---- P1-3 canonical hardening ----
  M("CA1", "canonical: object accessors accepted", "canonical", ['if (!d || !("value" in d)) return reject("unsupported_value"); // accessors: could return a different value on each read', "if (!d) return reject(\"unsupported_value\");"]),
  M("CA2", "canonical: Proxies accepted", "canonical", ['  if (types.isProxy(v)) return reject("unsupported_value"); // a Proxy can answer differently on every read\n', ""]),
  M("CA3", "canonical: forged CanonDecimal accepted", "canonical", ['return genuine.has(v) ? `{"$decimal":${JSON.stringify(v.text)}}` : reject("unsupported_value");', 'return `{"$decimal":${JSON.stringify(v.text)}}`;']),
  M("CA4", "canonical: arrays with extra/hidden properties accepted", "canonical", ['    if (names.length !== v.length + 1 || Object.getOwnPropertySymbols(v).length > 0) return reject("unsupported_value");\n', ""]),
  M("CA5", "canonical: array index accessors accepted", "canonical", ['      if (!d || !("value" in d) || !d.enumerable) return reject("unsupported_value"); // holes, getters\n', "      if (!d) return reject(\"unsupported_value\");\n"]),
  M("CA6", "canonical: non-enumerable object properties silently dropped", "canonical", ['  if (Object.getOwnPropertyNames(obj).length !== keys.length) return reject("unsupported_value"); // non-enumerable properties are invisible, hence ambiguous\n', ""]),
  M("CA7", "canonical: Array subclasses accepted", "canonical", ['    if (Object.getPrototypeOf(v) !== Array.prototype) return reject("unsupported_value"); // subclasses\n', ""]),
  M("CA8", "fingerprint input: Proxies accepted", "fingerprint", ["  if (types.isProxy(v)) return bad();\n", ""]),
  M("CA9", "fingerprint input: accessors accepted (value read as undefined)", "fingerprint", ['    if (!d || !("value" in d)) return bad();\n    out[k] = detach(d.value, depth + 1);', "    out[k] = detach(d?.value, depth + 1);"]),
  M("CA10", "canonical: CanonSet member list not frozen", "canonical", ["this.items = Object.freeze(items);", "this.items = items;"]),
  M("CA11", "canonical: forged CanonSet accepted", "canonical", ['    if (!genuine.has(v)) return reject("unsupported_value");\n', ""]),
  M("CA12", "canonical: negative zero accepted", "canonical", ["if (!Number.isFinite(v) || Object.is(v, -0)) return reject(\"unsupported_value\");", "if (!Number.isFinite(v)) return reject(\"unsupported_value\");"]),
];

function run(): { failed: boolean; tail: string } {
  try {
    execFileSync("npx", ["vitest", "run", "packages/core/test/signals-", "packages/db/test/proposed-0049-contract-parity.test.ts", "--no-file-parallelism"], { cwd: ROOT, stdio: "pipe", timeout: 300_000 });
    return { failed: false, tail: "" };
  } catch (e) { return { failed: true, tail: String((e as { stdout?: Buffer }).stdout ?? "").split("\n").filter((l) => /×|FAIL/.test(l)).slice(0, 2).join(" | ").slice(0, 160) }; }
}

if (process.argv[1]?.endsWith("signals-mutation.ts")) {
  const filter = process.argv[2] ?? "";
  let survived = 0, killed = 0, equivalent = 0;
  for (const m of MUTATIONS.filter((x) => x.id.includes(filter) || x.what.includes(filter))) {
    const file = path.join(ROOT, m.file);
    const original = readFileSync(file, "utf8");
    let mutated = original;
    for (const [find, replace] of m.edits) {
      const n = mutated.split(find).length - 1;
      if (n !== 1) { console.log(`${m.id}\tSKIPPED (find pattern occurs ${n}x)\t${m.what}`); mutated = ""; break; }
      mutated = mutated.replace(find, () => replace);
    }
    if (mutated === "") continue;
    try {
      writeFileSync(file, mutated);
      const r = run();
      if (r.failed) { killed++; console.log(`${m.id}\tKILLED\t${m.what}\t${r.tail}`); }
      else if (m.equivalent) { equivalent++; console.log(`${m.id}\tEQUIVALENT\t${m.what}\t${m.equivalent}`); }
      else { survived++; console.log(`${m.id}\tSURVIVED\t${m.what}`); }
    } finally { writeFileSync(file, original); }
  }
  console.log(`\nkilled=${killed} equivalent=${equivalent} survived=${survived}`);
  process.exit(survived ? 1 : 0);
}
