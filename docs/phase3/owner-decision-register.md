# Canonical owner decision register (S22) — recommendations only; **no row is approved**

## Identifier reconciliation
Two earlier schemes reuse `D1…D15` with DIFFERENT meanings: **FP-Dn** = docs/plans/first-party-ingestion-proposal.md (D1–D9), **P2-Dn** = docs/plans/owner-legal-decision-register.md (D1–D15). Same number ≠ same decision (FP-D1 provider integration vs P2-D1 commercial email; FP-D4 rejection ledger vs P2-D4 phone-wide suppression; FP-D5 evaluation erasure vs P2-D5 platform exemptions). Canonical IDs below are **OD-nn**; cite OD ids only.

| OD | Decision | Was | Recommended | Alternative | Est. cost [A] | Dev blocker | Prod blocker | Owner action | Legal review |
|---|---|---|---|---|---|---|---|---|---|
| 01 | Commercial communication authorization | P2-D1 | recorded purpose-specific consent (as built) | soft opt-in for customers | $0 | No | Yes | approve policy | Yes |
| 02 | Separate ingestion service | FP-D2/P2-D2 | separate small service + own DB role | in-app route handlers (current flagged path) | +$7–$25/mo | No | Yes | choose, provision | No |
| 03 | Secret management | FP-D3/P2-D3 | managed secret store + rotation runbook | Render env vars + rotation doc | $0–$5/mo | No | Yes | choose; generate keys yourself | No |
| 04 | Phone-wide suppression | P2-D4 | STOP suppresses phone on all channels | channel-only | $0 | No | Yes | approve | Yes |
| 05 | Platform exemptions | P2-D5 | narrow written list, commercial still gated | none | $0 | No | Yes | approve list | Yes |
| 06 | Replay retention | FP-D6/P2-D6 | ≥ longest provider replay window + margin, id-only HMAC tombstones | indefinite | storage only | No | Yes | approve period | Yes |
| 07 | Contact-activity scoring | FP-D7/P2-D7 | approve `contact_activity` as separate zero-intent signal; no production scoring change until Phase 5 | none | $0 | No | No | approve | No |
| 08 | Authoritative suppression source | FP-D8/P2-D8 | ledger authoritative after migration, dual-read | legacy only | $0 | No | Yes | approve | No |
| 09 | Suppression retention after erasure | FP-D9/P2-D9 | indefinite hashed opt-out evidence | fixed years | $0 | No | Yes | approve | Yes |
| 10 | Legacy suppression migration | P2-D10 | owner-run one-time import via evidence path | leave dual-read | $0 | No | Yes | run after review | No |
| 11 | Evaluation erasure | FP-D5/P2-D11 | erase PII, keep non-identifying aggregates | keep all | $0 | No | No | approve | Yes |
| 12 | Contact-key rotation | P2-D12 | versioned keys + dual-read window (built) | none | $0 | No | Yes | approve cadence | No |
| 13 | Provider retries | P2-D13 | Twilio `#rc/#rp` + fallback; Postmark policy | defaults | $0 | No | Yes | set in consoles | No |
| 14 | Backup and audit retention | P2-D14 | encrypted, bounded; suppression restored first | longer | $0–$10/mo | No | Yes | approve | Yes |
| 15 | Job-photo cleanup | P2-D15 | `git rm --cached` follow-up commit | history rewrite | $0 | No | No | approve; separate commit | No |
| 16 | Independent outage durability for STOP | new (Phase 2 limitation) | separate store/service so a STOP survives a total DB outage | accept limitation, keep affected outreach disabled | +$7–$25/mo | No | Yes | choose | No |
| 17 | Network exposure | new | private connectivity + /32 allowlist (network-hardening.md) | keep wildcard (not acceptable) | $0 | No | Yes | execute steps | No |
| 18 | Rejection ledger / retention | FP-D4 | minimal ledger, no payloads (counters built; ledger not built) | none | $0 | No | No | approve | Yes |
| 19 | Provider integration mode | FP-D1 | durable authenticated relay for existing Twilio; direct for new | per-provider | $0 | No | No | approve | No |
| 20 | Backup plan tier / PITR | new | choose plan with PITR for RPO ≤ 1 h | daily logical dumps | [U] verify pricing | No | Yes | choose | No |
Costs are assumptions [A], not quotes. No recommendation is converted into an approval.
