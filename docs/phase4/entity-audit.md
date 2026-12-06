# Phase 4 — Existing customer / opportunity architecture audit (S3)

Evidence tags: [V] verified by reading the accepted schema/code · [T] tested · [A] analysis · [U] unverified · [B] known boundary.

## 1. What exists today (accepted migrations 0001–0029 + Phase 1–3 proposals) [V]

| Entity | Table (migration) | Key facts |
|---|---|---|
| Contact (CRM person) | `contacts` (0004) | tenant-scoped; `email`, `phone` stored as **raw text**; unique `(tenant_id, lower(email))` only; `source` ∈ manual/inbox/crm_sync/agent. **No unique constraint on phone** and no normalization. |
| CRM deal (synced) | `crm_records` (0004) | provider deal (hubspot/fake) optionally linked to a contact. |
| Prospect (Scout/Lead Finder) | `prospects` (0011) | tenant-scoped; `contact_id` optional FK to `contacts`; raw `email`/`phone`/address; `dedupe_key` unique per tenant; `retention_until` NOT NULL; `demo` flag. |
| Opportunity | `opportunities` (0011) | `prospect_id` NOT NULL FK; `stage` ∈ prospect/engaged/qualified/opportunity/**disqualified**; heuristic `score`, `signal_ids`; **vertical currently CHECKed to `'roofing'`** [V]. |
| Native deals / notes / forms | `deals`, `contact_notes`, `lead_forms` (0027, **proposed, not applied**) | Not part of the accepted baseline. |
| First-party signal events | `lead_signal_events` (0049, proposed/accepted for Phase 1) | `prospect_id` + `prospect_link_basis` columns, HMAC `contact_key_hmac`/`version`, provenance, verification status; Phase 3 processing queue `signal_processing_state` (0051). |
| Communication state | `communication_ledger` (0050), legacy `suppression_list`/`memory_records`/`communication_permissions` | Keyed by **contact key / normalized contact**, not by customer id. |

## 2. Findings that shape identity design [V]/[A]
1. **There is no customer identity table.** Identity is spread across `contacts` (CRM person), `prospects` (Lead Finder subject), and raw strings. The *prospect* is the only entity that both opportunities and signal events attach to, so it is the correct anchor for identity relationships. (Anchoring on `contacts` would leave 100% of Phase 3 events and all opportunities unreachable.)
2. **Raw contact data lives in `contacts`/`prospects`.** The Phase 1 contact-key design (tenant-scoped HMAC) exists precisely so event data never needs the raw value; the registry therefore stores **only HMACs** and never copies raw email/phone.
3. **No existing normalization of stored phones/emails** → matching by raw text would silently mismatch (`(312) 555-0100` vs `+13125550100`, case variants). Matching must use the Phase 1 canonicalization + keyed HMAC, with all key versions.
4. **No history.** A prospect row carries one phone; reassignment overwrites it. Historical ownership cannot be reconstructed from existing tables, which is why the registry stores validity intervals and ends relationships instead of rewriting them.
5. **Opportunity vertical is `roofing`-only** in the accepted CHECK. Identity code therefore treats `vertical` as opaque and never filters/creates by it. Opportunity creation stays outside Phase 4. [B for auto-glass: the schema must be extended by a separate reviewed migration before non-roofing opportunities can exist.]
6. **Closed opportunities exist as `disqualified`** (`disqualified_reason` NOT NULL). There is no `won`/`lost` stage; "closed" = disqualified. Association never reopens or selects one.
7. **Tenant isolation** is RLS + `app.tenant_id`; every new Phase 4 table follows it (FORCE RLS) [T].
8. **Communication permission is not identity.** Authorization is decided at dispatch by Phase 2 from the ledger keyed by contact key; nothing in the entity model grants permission by identity [V, T — `identity-resolver.test.ts` structural check, `p4-identity-sql.test.ts` ledger snapshot].

## 3. Implications / constraints carried into the design
- Anchor = `prospects`. Relationship = `(tenant, prospect, channel, key_hmac, key_version)` with `basis`, validity interval, end reason.
- Duplicates are *detected* (shared key across prospects), never merged; no consent transfer.
- No existing data is rewritten or backfilled; the registry starts empty and is populated by explicit, evidence-bearing registration.
- Opportunity linkage is read-only (`identity_candidate_opportunities`).
