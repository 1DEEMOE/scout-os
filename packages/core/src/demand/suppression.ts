import { blocksCommunication, combineLegacyAndLedger, type EffectiveState, type LedgerChannel } from "../compliance/ledger-state";
import type { LedgerPort } from "../compliance/ledger-adapter";

/**
 * ONE suppression authority for every Project Demand workflow (Wave 2B, owner decision D13).
 *
 * The authority is the communication ledger (proposed 0050, `comm_effective_state`, reference calculator `ledger-state.ts`). This module creates NO list and stores NOTHING.
 * It is the single decision point that discovery display, matching, research, CRM conversion, acquisition review and communication all call, and it answers only from
 * the ledger (plus, during the dual-read period, ONE legacy answer the caller reads from the legacy store of record).
 *
 * Boundaries preserved: TENANT (the authority is bound to one tenant; a mismatch is refused), IDENTITY (organization subjects and contact subjects are separate lookups),
 * CHANNEL (contact lookups carry the channel and the ledger's own scope reach rules apply), PURPOSE (consent never crosses purposes; suppression covers every purpose).
 *
 * FAIL CLOSED: an authority that is missing, bound to another tenant, not adopted without a legacy answer, unreadable, slow, or throwing blocks the action. An action that
 * needs an identified subject and has none is blocked. "no_record" is never permission to communicate: communication still needs the consent gate (compliance/authorization.ts).
 */
export type SuppressionAction = "discover_display" | "match" | "research" | "crm_convert" | "acquisition_review" | "communicate";
export const SUPPRESSION_ACTIONS: readonly SuppressionAction[] = ["discover_display", "match", "research", "crm_convert", "acquisition_review", "communicate"];

/** Actions that cannot proceed without an identified subject (an organization, or for `communicate` a contact). */
const NEEDS_SUBJECT: ReadonlySet<SuppressionAction> = new Set(["crm_convert", "acquisition_review", "communicate"]);

export interface SuppressionAuthority {
  readonly tenantId: string;
  /** False when the ledger table is not in the database. Throwing is treated as unreadable. */
  adopted(): Promise<boolean>;
  /** Effective ledger state of an ORGANIZATION subject (a ledger entry under the organization namespace, scope all_channels). */
  organization(orgKey: string): Promise<EffectiveState>;
  /**
   * Effective ledger state of an organization suppression whose scope EXPLICITLY includes its known contacts (namespace `orgc:`).
   * Only this entry kind blocks communication with contacts of that organization; a plain organization entry never does.
   */
  organizationWithContacts(orgKey: string): Promise<EffectiveState>;
  /** Effective ledger state of a contact for one channel and purpose. The caller never passes a raw contact into a log. */
  contact(channel: LedgerChannel, canonical: string, purpose?: string): Promise<EffectiveState>;
}

export interface SuppressionSubject {
  tenantId: string;
  /** Normalised organization key (see `orgKeyOf`). */
  orgKey?: string | null;
  contact?: { channel: LedgerChannel; canonical: string } | null;
  purpose?: string;
  /** The ONE legacy answer for this subject (for example the legacy store of record), if the caller could read it. undefined = unknown. */
  legacySuppressed?: boolean;
}

export type SuppressionReason =
  | "clear" | "ledger_suppressed" | "legacy_suppressed" | "conflict_fail_closed"
  | "authority_unavailable" | "tenant_mismatch" | "subject_unidentified" | "ledger_not_adopted_no_legacy_answer";

export interface SuppressionVerdict {
  allowed: boolean;
  reason: SuppressionReason;
  /** True when the block is because suppression could not be established, not because a suppression exists. */
  failedClosed: boolean;
  /** True for `communicate`: clear suppression is necessary, never sufficient. The consent and authorization gate still decides. */
  consentStillRequired: boolean;
}

/** Same normalisation as the SQL in 0060 (lower(btrim(regexp_replace(name, '[^A-Za-z0-9]+', ' ', 'g')))). */
export const orgKeyOf = (name: string): string => name.replace(/[^A-Za-z0-9]+/g, " ").trim().toLowerCase();

const blocked = (reason: SuppressionReason, failedClosed: boolean, action: SuppressionAction): SuppressionVerdict =>
  ({ allowed: false, reason, failedClosed, consentStillRequired: action === "communicate" });

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => { const t = setTimeout(() => reject(new Error("suppression authority timed out")), ms); p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); }); });

export interface ResolveOptions { timeoutMs?: number }

export async function resolveSuppression(authority: SuppressionAuthority | undefined, action: SuppressionAction, subject: SuppressionSubject, opts: ResolveOptions = {}): Promise<SuppressionVerdict> {
  if (!SUPPRESSION_ACTIONS.includes(action)) return blocked("authority_unavailable", true, "communicate");
  if (!authority) return blocked("authority_unavailable", true, action);
  if (!subject.tenantId || authority.tenantId !== subject.tenantId) return blocked("tenant_mismatch", true, action);
  const org = subject.orgKey && subject.orgKey.length > 0 ? subject.orgKey : null;
  const contact = subject.contact ?? null;
  if (NEEDS_SUBJECT.has(action) && !org && !contact) return blocked("subject_unidentified", true, action);
  if (action === "communicate" && !contact) return blocked("subject_unidentified", true, action);
  if (!org && !contact) return { allowed: true, reason: "clear", failedClosed: false, consentStillRequired: false }; // nothing to look up: an anonymous record has no organization to suppress
  const ms = opts.timeoutMs ?? 2000;
  try {
    const adopted = await withTimeout(authority.adopted(), ms);
    if (!adopted) {
      if (subject.legacySuppressed === undefined) return blocked("ledger_not_adopted_no_legacy_answer", true, action);
      return subject.legacySuppressed ? blocked("legacy_suppressed", false, action) : { allowed: true, reason: "clear", failedClosed: false, consentStillRequired: action === "communicate" };
    }
    const states: EffectiveState[] = [];
    // Scope rules (owner decision, Convergence): an organization-record suppression (`org:`) blocks organization-level actions only. An organization suppression
    // blocks a contact at that organization only when its scope explicitly says so (`orgc:`). A contact opt-out never touches the organization or other contacts.
    if (org && action !== "communicate") states.push(await withTimeout(authority.organization(org), ms));
    if (org) states.push(await withTimeout(authority.organizationWithContacts(org), ms));
    if (contact) states.push(await withTimeout(authority.contact(contact.channel, contact.canonical, subject.purpose), ms));
    for (const s of states) if (blocksCommunication(s)) return blocked("ledger_suppressed", false, action);
    // Legacy answer, if the caller has one: any suppression wins; a legacy suppression the ledger contradicts with consent is an unresolved conflict and stays blocked.
    const worst: EffectiveState = states.includes("consented") ? "consented" : "no_record";
    const d = combineLegacyAndLedger(subject.legacySuppressed === true, worst);
    if (d.blocked) return blocked(d.reason === "conflict_fail_closed" ? "conflict_fail_closed" : "legacy_suppressed", d.reason === "conflict_fail_closed", action);
    return { allowed: true, reason: "clear", failedClosed: false, consentStillRequired: action === "communicate" };
  } catch {
    return blocked("authority_unavailable", true, action);
  }
}

export interface FilterResult<T> { kept: T[]; withheld: { item: T; verdict: SuppressionVerdict }[]; failedClosed: boolean }

/** Filters a result set through the authority. If the authority cannot answer at all, EVERYTHING is withheld (fail closed), never shown. */
export async function filterBySuppression<T>(authority: SuppressionAuthority | undefined, action: SuppressionAction, tenantId: string, items: readonly T[], subjectOf: (item: T) => Omit<SuppressionSubject, "tenantId">, opts: ResolveOptions = {}): Promise<FilterResult<T>> {
  const kept: T[] = []; const withheld: { item: T; verdict: SuppressionVerdict }[] = []; const cache = new Map<string, SuppressionVerdict>();
  for (const item of items) {
    const sub = subjectOf(item); const key = JSON.stringify([sub.orgKey ?? null, sub.contact ?? null, sub.purpose ?? null, sub.legacySuppressed ?? null]);
    let v = cache.get(key);
    if (!v) { v = await resolveSuppression(authority, action, { ...sub, tenantId }, opts); cache.set(key, v); }
    if (v.allowed) kept.push(item); else withheld.push({ item, verdict: v });
  }
  return { kept, withheld, failedClosed: withheld.some((w) => w.verdict.failedClosed) };
}

/**
 * Builds the authority from the existing ledger port. `orgSubjectKey` and `contactKeys` are injected because key derivation belongs to the keyring (Phase 1/3 wiring);
 * nothing here derives or stores keys. Organization subjects live in the SAME ledger under a separate key namespace (proposal in doc 83), so there is no second table.
 */
export function ledgerAuthority(port: LedgerPort, tenantId: string, keys: { orgSubjectKeys(tenantId: string, orgKey: string): string[]; orgContactSubjectKeys(tenantId: string, orgKey: string): string[]; contactKeys(tenantId: string, channel: LedgerChannel, canonical: string): string[] }): SuppressionAuthority {
  return {
    tenantId,
    adopted: () => port.adopted(),
    organization: (orgKey) => port.state("email", keys.orgSubjectKeys(tenantId, orgKey)),
    organizationWithContacts: (orgKey) => port.state("email", keys.orgContactSubjectKeys(tenantId, orgKey)),
    contact: (channel, canonical, purpose) => port.state(channel, keys.contactKeys(tenantId, channel, canonical), purpose),
  };
}
