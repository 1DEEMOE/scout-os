import { describe, expect, it } from "vitest";
import { effectiveState, type LedgerEntry, type LedgerChannel } from "../src/compliance/ledger-state";
import type { LedgerPort } from "../src/compliance/ledger-adapter";
import { filterBySuppression, ledgerAuthority, orgKeyOf, resolveSuppression, type SuppressionAuthority } from "../src/demand/suppression";

const T = "tenant-a";
function make(entries: LedgerEntry[], opts: { adopted?: boolean; throws?: boolean; tenant?: string } = {}): SuppressionAuthority {
  const port: LedgerPort = {
    adopted: async () => { if (opts.throws) throw new Error("db down"); return opts.adopted ?? true; },
    state: async (channel, keys, purpose) => { if (opts.throws) throw new Error("db down"); return effectiveState(entries, channel as LedgerChannel, keys, purpose); },
  };
  return ledgerAuthority(port, opts.tenant ?? T, { orgSubjectKeys: (_t, o) => [`org:${o}`], orgContactSubjectKeys: (_t, o) => [`orgc:${o}`], contactKeys: (_t, c, v) => [`${c}:${v}`] });
}
const sup = (key: string, seq = 1): LedgerEntry => ({ seq, channel: "email", scope: "all_channels", kind: "suppress", independentEvidence: false, contactKey: key });

describe("suppression scope rules (Convergence owner decision)", () => {
  const c = (canonical: string) => ({ channel: "email" as const, canonical });
  it("an organization-record suppression does not block communicating with a consenting known contact", async () => {
    const a = make([sup("org:acme")]);
    expect((await resolveSuppression(a, "communicate", { tenantId: T, orgKey: "acme", contact: c("a@acme.test") })).allowed).toBe(true);
    expect((await resolveSuppression(a, "discover_display", { tenantId: T, orgKey: "acme" })).reason).toBe("ledger_suppressed");
    expect((await resolveSuppression(a, "crm_convert", { tenantId: T, orgKey: "acme", contact: c("a@acme.test") })).reason).toBe("ledger_suppressed");
  });
  it("an explicit organization-including-contacts suppression blocks the org and every contact at it, for every action", async () => {
    const a = make([sup("orgc:acme")]);
    for (const action of ["discover_display", "match", "research", "crm_convert", "acquisition_review"] as const)
      expect((await resolveSuppression(a, action, { tenantId: T, orgKey: "acme" })).reason).toBe("ledger_suppressed");
    expect((await resolveSuppression(a, "communicate", { tenantId: T, orgKey: "acme", contact: c("a@acme.test") })).reason).toBe("ledger_suppressed");
    expect((await resolveSuppression(a, "communicate", { tenantId: T, orgKey: "other", contact: c("b@other.test") })).allowed).toBe(true);
  });
  it("an individual opt-out blocks only that individual: not the organization, not another contact, not another organization", async () => {
    const a = make([sup("email:a@acme.test")]);
    expect((await resolveSuppression(a, "communicate", { tenantId: T, orgKey: "acme", contact: c("a@acme.test") })).reason).toBe("ledger_suppressed");
    expect((await resolveSuppression(a, "communicate", { tenantId: T, orgKey: "acme", contact: c("z@acme.test") })).allowed).toBe(true);
    for (const action of ["discover_display", "match", "research", "acquisition_review"] as const)
      expect((await resolveSuppression(a, action, { tenantId: T, orgKey: "acme" })).allowed).toBe(true);
    expect((await resolveSuppression(a, "communicate", { tenantId: T, orgKey: "beta", contact: c("a@beta.test") })).allowed).toBe(true);
  });
  it("tenant boundary holds: another tenant's orgc entry is never consulted", async () => {
    expect((await resolveSuppression(make([sup("orgc:acme")], { tenant: "tenant-b" }), "match", { tenantId: T, orgKey: "acme" })).reason).toBe("tenant_mismatch");
  });
});

describe("one suppression authority (D13)", () => {
  it("normalises organization keys exactly like the SQL", () => { expect(orgKeyOf("  Acme, Inc.!! ")).toBe("acme inc"); });
  it("blocks a suppressed organization for every action, and allows a clear one", async () => {
    const a = make([sup("org:acme inc")]);
    for (const action of ["discover_display", "match", "research", "crm_convert", "acquisition_review"] as const) {
      expect((await resolveSuppression(a, action, { tenantId: T, orgKey: "acme inc" })).reason).toBe("ledger_suppressed");
      expect((await resolveSuppression(a, action, { tenantId: T, orgKey: "other co" })).allowed).toBe(true);
    }
  });
  it("fails closed when the authority is missing, throws, is slow, or is bound to another tenant", async () => {
    expect((await resolveSuppression(undefined, "match", { tenantId: T, orgKey: "x" })).failedClosed).toBe(true);
    expect((await resolveSuppression(make([], { throws: true }), "research", { tenantId: T, orgKey: "x" })).reason).toBe("authority_unavailable");
    expect((await resolveSuppression(make([], { tenant: "tenant-b" }), "match", { tenantId: T, orgKey: "x" })).reason).toBe("tenant_mismatch");
    const slow: SuppressionAuthority = { tenantId: T, adopted: () => new Promise(() => {}), organization: async () => "no_record", organizationWithContacts: async () => "no_record", contact: async () => "no_record" };
    const v = await resolveSuppression(slow, "match", { tenantId: T, orgKey: "x" }, { timeoutMs: 20 });
    expect(v.reason).toBe("authority_unavailable");
  });
  it("blocks actions that need a subject when none is identified", async () => {
    const a = make([]);
    for (const action of ["crm_convert", "acquisition_review", "communicate"] as const) expect((await resolveSuppression(a, action, { tenantId: T })).reason).toBe("subject_unidentified");
    expect((await resolveSuppression(a, "communicate", { tenantId: T, orgKey: "acme" })).reason).toBe("subject_unidentified"); // org alone is not a recipient
    expect((await resolveSuppression(a, "discover_display", { tenantId: T })).allowed).toBe(true); // anonymous record: nothing to suppress
  });
  it("keeps channel and purpose boundaries; no_record is never permission to communicate", async () => {
    const entries: LedgerEntry[] = [{ seq: 1, channel: "sms", scope: "channel_only", kind: "suppress", independentEvidence: false, contactKey: "sms:+15550001" }];
    const a = make(entries);
    const sms = await resolveSuppression(a, "communicate", { tenantId: T, contact: { channel: "sms", canonical: "+15550001" } });
    const email = await resolveSuppression(a, "communicate", { tenantId: T, contact: { channel: "email", canonical: "+15550001" } });
    expect(sms.allowed).toBe(false); expect(email.allowed).toBe(true); expect(email.consentStillRequired).toBe(true);
    const consent: LedgerEntry[] = [{ seq: 1, channel: "email", scope: "channel_only", kind: "consent_granted", independentEvidence: true, contactKey: "email:a@b.c", purposeScope: "marketing" }];
    expect((await resolveSuppression(make(consent), "communicate", { tenantId: T, contact: { channel: "email", canonical: "a@b.c" }, purpose: "review_request" })).allowed).toBe(true); // clear of suppression; consent gate still decides
  });
  it("before adoption it needs the ONE legacy answer, otherwise it fails closed", async () => {
    const a = make([], { adopted: false });
    expect((await resolveSuppression(a, "match", { tenantId: T, orgKey: "x" })).reason).toBe("ledger_not_adopted_no_legacy_answer");
    expect((await resolveSuppression(a, "match", { tenantId: T, orgKey: "x", legacySuppressed: true })).reason).toBe("legacy_suppressed");
    expect((await resolveSuppression(a, "match", { tenantId: T, orgKey: "x", legacySuppressed: false })).allowed).toBe(true);
  });
  it("a legacy suppression the ledger contradicts with consent is an unresolved conflict and stays blocked", async () => {
    const a = make([{ seq: 1, channel: "email", scope: "channel_only", kind: "consent_granted", independentEvidence: true, contactKey: "email:a@b.c" }]);
    const v = await resolveSuppression(a, "communicate", { tenantId: T, contact: { channel: "email", canonical: "a@b.c" }, legacySuppressed: true });
    expect(v.reason).toBe("conflict_fail_closed"); expect(v.failedClosed).toBe(true);
  });
  it("only independent evidence lifts a suppression", async () => {
    const weak = make([sup("email:a@b.c"), { seq: 2, channel: "email", scope: "channel_only", kind: "consent_granted", independentEvidence: false, contactKey: "email:a@b.c" }]);
    expect((await resolveSuppression(weak, "communicate", { tenantId: T, contact: { channel: "email", canonical: "a@b.c" } })).allowed).toBe(false);
    const strong = make([sup("email:a@b.c"), { seq: 2, channel: "email", scope: "channel_only", kind: "consent_granted", independentEvidence: true, contactKey: "email:a@b.c" }]);
    expect((await resolveSuppression(strong, "communicate", { tenantId: T, contact: { channel: "email", canonical: "a@b.c" } })).allowed).toBe(true);
  });
  it("filters result sets and withholds everything when the authority is unavailable", async () => {
    const items = [{ id: 1, org: "acme" }, { id: 2, org: "beta" }, { id: 3, org: "acme" }];
    const r = await filterBySuppression(make([sup("org:acme")]), "discover_display", T, items, (i) => ({ orgKey: i.org }));
    expect(r.kept.map((i) => i.id)).toEqual([2]); expect(r.withheld.length).toBe(2); expect(r.failedClosed).toBe(false);
    const down = await filterBySuppression(make([], { throws: true }), "discover_display", T, items, (i) => ({ orgKey: i.org }));
    expect(down.kept).toEqual([]); expect(down.failedClosed).toBe(true);
  });
});
