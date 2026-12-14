# 92 — Canonical suppression integration plan

Owner decisions applied: one authoritative ledger; organization suppression blocks contacts only when its scope explicitly says so; individual opt-outs never spread; tenant/identity/channel/purpose boundaries preserved; redundant storage removed only by an approved migration with demonstrated preservation.

## Implemented now (tested: 13 resolver tests, typecheck clean)
- Ledger key namespaces: `org:` = the organization **record** only; `orgc:` = the organization **including its known contacts** (explicit, opt-in scope); contact keys unchanged.
- Resolver: organization-level actions (display, match, research, CRM convert, acquisition review) check `org:` and `orgc:`; `communicate` checks the contact and `orgc:` only. A plain `org:` entry never blocks a consenting contact; an `orgc:` entry blocks the organization and its contacts; a contact opt-out blocks that contact only. Tenant mismatch and fail-closed paths unchanged. `communicate` still requires the consent gate.
- Tests cover all four rules, other-org and other-contact isolation, and tenant boundary.

## Stores and disposition (proposed, nothing removed)
| Store | Role | Plan |
|---|---|---|
| `communication_ledger` (0050) | authority | keep |
| `demand_suppressions` (0060) | competing list | replace with ledger entries (`org:`/`orgc:`) via migration + backfill; keep until row-level preservation shown |
| `suppression_list` (applied) | legacy store of record | dual-read via resolver's `legacySuppressed`; retire only after ledger adoption |
| `platform_mail_suppressions` (0025) | platform hard bounces/complaints (global, no RLS) | separate purpose (provider deliverability); stays, but its hits must be written to the ledger as `suppress` events so one answer exists |

## Preservation proof required before removal (not yet done)
Per-tenant count and key-set equality (old store ⊆ ledger-effective-suppressed), zero un-suppressions, tested on a disposable copy; down-migration kept. Needs owner approval of the migration.
## Open decisions
1. Does any existing `demand_suppressions` semantics imply contact scope (would map to `orgc:`)? Needs owner confirmation per tenant data (none exists yet in any persistent DB).
2. Renumber collisions (doc 89) before authoring the backfill.

---
## Update (Convergence A+): superseded by doc 95
The consolidation is now designed and tested on disposable databases: migrations 0061 (bridge map) and 0062 (freeze, not drop), the keyring-backed backfill, the ledger-gated search and the single-subject guard. See `95-suppression-consolidation.md`. `demand_suppressions` is frozen, not removed; the ledger is the one authority.
