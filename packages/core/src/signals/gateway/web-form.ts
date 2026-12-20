import { randomUUID } from "node:crypto";
import { Keyring } from "../verification/contact-key";
import { assertNoClientTrustClaims, buildFormEvent, toInsertRow } from "../verification/contracts";
import { reject, SignalRejection } from "../verification/errors";
import { normalizeEmail } from "../verification/normalize";
import { resolveOccurrence } from "../verification/timestamps";
import { SecretKey } from "../verification/crypto";

/**
 * Website-form signal events. Forms are UNVERIFIED by construction:
 *   tenant      resolved server-side from the form token's channel (never from the submission)
 *   evidence    a server-generated submission id; the token identifies the FORM, not the customer
 *   time        server receipt only (a form has no authoritative time), never fresh-intent eligible
 *   claims      any client-supplied trust/verification/tenant/time/score field is REJECTED, not ignored
 * An unverified form is at most `possible` intent and can never be verified fresh intent, so it cannot make a Hot lead on its own.
 * The row is shaped for the ordinary application principal (0049 allows it to insert only unverified web_form rows).
 */
export function loadContactKeyring(env: Record<string, string | undefined> = process.env): Keyring {
  const raw = env.WOS_SIGNAL_KEYRING_CONTACT;
  if (raw === undefined || raw.trim() === "") return reject("missing_secret");
  let j: { active?: unknown; keys?: unknown };
  try { j = JSON.parse(raw) as typeof j; } catch { return reject("malformed_secret"); }
  if (typeof j !== "object" || j === null || typeof j.active !== "number" || typeof j.keys !== "object" || j.keys === null) return reject("malformed_secret");
  const m = new Map<number, SecretKey>();
  for (const [k, v] of Object.entries(j.keys as Record<string, unknown>)) {
    if (!/^[1-9][0-9]{0,2}$/.test(k) || typeof v !== "string") return reject("malformed_secret");
    m.set(Number(k), SecretKey.fromBase64(v));
  }
  return new Keyring(m, j.active);
}

export interface FormSignalInput {
  tenantId: string;
  /** The server-resolved channel/form id behind the public token. */
  formId: string;
  email: string;
  /** The raw client-controlled body, inspected only to refuse trust claims. */
  clientClaims: Record<string, unknown>;
  keyring: Keyring;
  now?: Date;
}
export interface FormSignalRow { row: Record<string, unknown>; submissionId: string }
export function buildFormSignalRow(i: FormSignalInput): FormSignalRow {
  assertNoClientTrustClaims(i.clientClaims);
  const now = i.now ?? new Date();
  const submissionId = randomUUID();
  const occurrence = resolveOccurrence({ mode: "live", receivedAt: now, intentCapable: false });
  const event = buildFormEvent({
    tenantId: i.tenantId, sourceSystem: "web_form", sourceRef: i.formId, kind: "contact_form", submissionId, occurrence,
    contact: { channel: "email", contact: normalizeEmail(i.email) }, keyring: i.keyring, clientClaims: i.clientClaims,
    consentContext: { scope: "respond_to_request", basis: "inbound_request", channel: "email" },
  });
  return { row: toInsertRow(event, "app_user"), submissionId };
}

/** Insert inside the request's tenant transaction, then let the database register provenance + a pending processing row. Atomic with the caller's transaction. */
export async function recordFormSignalTx(tx: { raw: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> } }, row: Record<string, unknown>): Promise<string> {
  const cols = Object.keys(row);
  if (!cols.every((c) => /^[a-z_]{1,40}$/.test(c))) throw new SignalRejection("invalid_metadata");
  const ins = await tx.raw.query(`INSERT INTO lead_signal_events (${cols.join(", ")}) VALUES (${cols.map((_, n) => `$${n + 1}`).join(", ")}) RETURNING id`, cols.map((c) => row[c]));
  const id = String(ins.rows[0]!.id);
  await tx.raw.query("SELECT signal_register_form_event($1)", [id]);
  return id;
}
