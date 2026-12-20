import pg from "pg";
import type { ClaimedWork } from "./signal-ingest";

/**
 * Identity store (proposed 0052). Runs on the SIGNAL_WORKER_DATABASE_URL principal (wos_signal_worker): it can only call the
 * lease-gated candidate read and the fenced commit. A missing URL means the capability is off; there is no fallback to DATABASE_URL.
 * Every call is its own transaction (the commit is atomic inside the database). Error text is reduced to a fixed code.
 */
export interface CandidateRow {
  keyId: string; prospectId: string; basis: "observed" | "crm_import" | "contact_confirmation" | "staff_confirmed"; keyVersion: number;
  validFrom: Date; validTo: Date | null; endedReason: string | null; intervalState: "current" | "ended" | "not_yet"; rejected: boolean; eventOccurredAt: Date;
}
export interface CommitInput {
  work: Pick<ClaimedWork, "tenantId" | "eventId" | "leaseToken">; ruleVersion: string;
  outcome: "verified_match" | "candidate_match" | "ambiguous_match" | "conflicting_match" | "unmatched" | "invalid_contact";
  selectedProspectId: string | null; selectedKeyId: string | null; candidateRefs: unknown[]; ownership: unknown[]; conflictReason: string | null;
  suppression: "none" | "suppressed" | "unknown"; reviewRequired: boolean; opportunityRef: string | null; opportunityDisposition: string | null;
}
export interface EventFactsRow { hasContactKey: boolean; authentic: boolean; alreadyLinked: boolean }
export interface OpportunityRow { prospectId: string; opportunityId: string; stage: "prospect" | "engaged" | "qualified" | "opportunity" | "disqualified"; vertical: string }
export type IdentityFailure = "stale_lease" | "evidence_changed" | "deadlock" | "serialization" | "database_error";
export class IdentityStoreError extends Error { constructor(readonly code: IdentityFailure) { super(code); this.name = "IdentityStoreError"; } }
export interface IdentityStore {
  candidates(work: Pick<ClaimedWork, "tenantId" | "eventId" | "leaseToken">): Promise<CandidateRow[]>;
  eventFacts(work: Pick<ClaimedWork, "tenantId" | "eventId" | "leaseToken">): Promise<EventFactsRow>;
  opportunities(work: Pick<ClaimedWork, "tenantId" | "eventId" | "leaseToken">): Promise<OpportunityRow[]>;
  commit(i: CommitInput): Promise<string>;
  close(): Promise<void>;
}
function classify(e: unknown): IdentityStoreError {
  const err = e as { code?: string; message?: string };
  if (err.code === "SG001" || /stale_lease/.test(err.message ?? "")) return new IdentityStoreError("stale_lease");
  if (err.code === "SG002" || /evidence_changed/.test(err.message ?? "")) return new IdentityStoreError("evidence_changed");
  if (err.code === "40P01") return new IdentityStoreError("deadlock");
  if (err.code === "40001") return new IdentityStoreError("serialization");
  return new IdentityStoreError("database_error");
}
export function createIdentityStore(url: string | undefined = process.env.SIGNAL_WORKER_DATABASE_URL): IdentityStore | null {
  if (!url) return null;
  const p = new pg.Pool({ connectionString: url, max: 4 });
  p.on("error", () => undefined);
  return {
    async candidates(w) {
      try {
        const r = await p.query("SELECT key_id, prospect_id, basis, key_version, valid_from, valid_to, ended_reason, interval_state, rejected, event_occurred_at FROM identity_candidates($1, $2, $3)", [w.tenantId, w.eventId, w.leaseToken]);
        return r.rows.map((x) => ({ keyId: x.key_id, prospectId: x.prospect_id, basis: x.basis, keyVersion: x.key_version, validFrom: x.valid_from, validTo: x.valid_to, endedReason: x.ended_reason, intervalState: x.interval_state, rejected: x.rejected, eventOccurredAt: x.event_occurred_at }));
      } catch (e) { throw classify(e); }
    },
    async eventFacts(w) {
      try { const r = (await p.query("SELECT has_contact_key, authentic, already_linked FROM identity_event_facts($1, $2, $3)", [w.tenantId, w.eventId, w.leaseToken])).rows[0]; return { hasContactKey: r.has_contact_key, authentic: r.authentic, alreadyLinked: r.already_linked }; } catch (e) { throw classify(e); }
    },
    async opportunities(w) {
      try { return (await p.query("SELECT prospect_id, opportunity_id, stage, vertical FROM identity_candidate_opportunities($1, $2, $3)", [w.tenantId, w.eventId, w.leaseToken])).rows.map((x) => ({ prospectId: x.prospect_id, opportunityId: x.opportunity_id, stage: x.stage, vertical: x.vertical })); } catch (e) { throw classify(e); }
    },
    async commit(i) {
      try {
        const r = await p.query("SELECT identity_resolve_commit($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$14) id", [
          i.work.tenantId, i.work.eventId, i.work.leaseToken, i.ruleVersion, i.outcome, i.selectedProspectId, i.selectedKeyId, JSON.stringify(i.candidateRefs), JSON.stringify(i.ownership),
          i.conflictReason, i.suppression, i.reviewRequired, i.opportunityRef, i.opportunityDisposition]);
        return r.rows[0].id as string;
      } catch (e) { throw classify(e); }
    },
    async close() { await p.end(); },
  };
}
