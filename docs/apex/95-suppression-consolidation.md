# 95 — One authoritative suppression ledger (Convergence A+, A+5)

Status: **proposed design + tooling, tested on disposable databases only. Nothing was applied, nothing was deleted.** Independent review required before adoption. These are author-generated tests; they are not independent acceptance.

## 1. Inventory of every suppression store

| Store | Where | Scope / semantics | Writers | Disposition |
|---|---|---|---|---|
| `communication_ledger` (proposed 0050) | tenant, append-only, FORCE RLS, HMAC keys | contact (email/sms/voice) and, in key namespaces `org:` / `orgc:`, organization subjects; suppress / revoke / consent; consent cannot lift a suppression without independent evidence | app_user (suppress only), owner (import_legacy), definer function (authenticated evidence) | **THE authority** |
| `demand_suppressions` (proposed 0060) | tenant, append-only | organization-level only (`org_key`), no contact scope | app_user INSERT | carried into the ledger as `org:` entries; frozen (0062), **not dropped** |
| `suppression_list` (applied 0011) | tenant, email only | individual email opt-out / bounce / complaint / manual | application | carried into the ledger as folded-email entries; **left in place** (applied, frozen migrations) |
| `memory_records` speed:stop/start/consent | tenant | SMS/phone STOP/START/consent | existing comms path | already mapped by 0050 `legacy_origin`; untouched |
| `platform_mail_suppressions` / `platform_mail_soft_bounces` (0025) | platform-wide, no tenant | transactional platform mail only | platform mail path | **separate by design** (no tenant subject exists); locked down in doc 94 |
| `demand_records.state.suppressed` (index flag) | derived | sticky per record, set from a `suppress` event or matching org | index | derived cache; the ledger now sits in front of it |

Conflicts found: (a) org-only legacy semantics vs the ledger's contact model, resolved by a plain `org:` entry that blocks organization-level actions only and is never widened to contacts (owner-approved scope rule, tested); (b) the ledger's `legacy_origin` enum did not allow `demand_suppressions`, extended in the (unadopted) 0050; (c) idempotency keys cannot contain spaces, so keys are a SHA-256 of tenant and legacy key; (d) the 0060 rollback guard and the new 0062 guard would pass **vacuously** for a non-bypass owner under FORCE RLS (see finding B-DB-2); both now fail closed.

## 2. Design

* The HMAC keys cannot be computed in SQL, so the move is application-side: `backfillLegacySuppressions` (packages/core/src/demand/suppression-keys.ts) runs as the owner principal per tenant, writes a ledger `import_legacy` entry then a bridge row in `suppression_legacy_map` (0061), idempotent on `(tenant, idempotency_key)` and `(tenant, store, key)`, so concurrent or repeated runs add nothing.
* `suppression_legacy_map` (0061) is the auditable bridge: it lets SQL prove completeness without knowing any key (`suppression_legacy_unmapped()`), and records the original reason, author and time for every legacy row. Owner-write, app_user read-only, tenant-isolated, append-only.
* `0062_demand_suppressions_freeze` refuses unless **every** row in **every** tenant is mapped and each mapped entry exists in the ledger as a `suppress`, then only revokes app_user INSERT. It requires an administrative principal because a normal owner sees no tenant under FORCE RLS. The table and rows stay, so every historical restriction keeps blocking.
* Dropping `demand_suppressions` is deliberately **not** part of this change. It is a later step after the ledger-backed resolver has run in production and been independently reviewed.
* Org/contact keys: `org:` and `orgc:` use the keyring's `candidate` sub-key with a scope tag no contact derivation uses; tenant and key version are inside the derivation, so equal names in two tenants give unrelated keys and an org key can never equal a contact key. All held key versions are consulted on read.

## 3. Required behaviours — where each is proven

| Behaviour | Proof |
|---|---|
| Org suppression blocks organization-level actions | `proposed-0061-suppression-map.test.ts` (resolver over a backfilled ledger: discover_display, match, research, crm_convert, acquisition_review); `demand-authorized-search.test.ts` |
| Explicit org+contacts suppression blocks its known contacts; plain org suppression does not | both tests (`communicate` cases) |
| Individual opt-outs block that individual, any case | backfill test (`Owner@Acme.test` blocked from a `suppression_list` row) |
| Consent cannot override an active suppression | ledger rejects non-evidenced consent (backfill test, 0061 test) |
| Unavailable authority blocks | `failedClosed` in both tests; search withholds every org-bound result |
| No cross-tenant disclosure | tenant B sees none of A's map/ledger rows; same org name in B stays clear; authority bound to another tenant is refused |
| Completeness | `suppression_legacy_unmapped()` per tenant; 0062 refuses with the exact unmapped count and for dangling bridge rows |
| No un-suppression | legacy rows unchanged after 0062 (count and content); rollback leaves ledger entries |
| Concurrent updates | backfill run twice yields 0 new rows (ON CONFLICT DO NOTHING on both tables) |
| Withdrawal / opt-out | withdrawal without independent evidence is rejected; the organization stays suppressed |
| Rollback limits | down of 0062 restores INSERT (no data changed); down of 0061 drops only the bridge, the ledger keeps every restriction; the ledger down (0050) deletes entries by design (export first, legacy stores still exist) |

## 4. Resolver integration

* Discovery display and matching: `runAuthorizedSearch` (demand/authorized-search.ts) gates the ranked page through the ONE authority. Withheld counts are reported, never silent; an unreachable authority withholds every organization-bound result.
* Research, CRM conversion, acquisition review, communication: `requireSuppressionClear` throws `SuppressionBlocked` unless the resolver allows the action. For `communicate`, "allowed" means only "not suppressed"; the consent gate still decides.
* **Not wired (disconnected, see doc 96):** the Demand module has no web router yet, so there is no production caller of either function. The first router that exposes Demand search must call `runAuthorizedSearch`; the CRM lead-conversion and research-enqueue services must call `requireSuppressionClear` before acting. The existing communication gate (`compliance/suppression-gate.ts`, `checkSuppression`) already dual-reads the ledger through `ledger-adapter.ts` and is unchanged.

## 5. Findings

* **B-DB-2 (fixed in proposed SQL):** rollback/verification guards that read RLS-forced tables pass vacuously for a non-bypass owner. 0060's down and 0062 now require an administrative principal (superuser or BYPASSRLS) and fail closed. The rehearsal script honours `principal` / `downPrincipal` in the manifest.
* **Operator note:** production wiring of the keyring (`setContactKeyring`) is still a Phase 3 deliverable; without it the ledger read fails closed, which is the intended safe default.

## 6. Owner decisions requested

1. Approve the freeze-not-drop design for `demand_suppressions` (replaces the earlier "confirm replaced" question).
2. Confirm that a legacy organization suppression maps to the **`org:` (organization-level only)** scope, not `orgc:`.
3. Approve an independent reviewer for 0050 + 0061 + 0062 before any adoption.
