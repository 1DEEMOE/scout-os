# Lead-discovery source audit (S27)

Evidence tags: [V] verified in code · [T] executed test · [A] assumption · [U] unresolved · [B] production blocker. Nothing here connects a live provider, buys a list or scrapes a site.

## Implemented in code (what a lead can actually come from today)
| Source | Where | What it produces | Status |
|---|---|---|---|
| Customer's own CSV / CRM import | `scout/csv.ts`, `importProspects` | prospects with an attested `usage_rights` statement and retention date | [V][T] works; requires the owner's attestation that they may use the list |
| Inbound SMS (provider-signed) | Phase 3 gateway, `ingestTwilioSmsRequest` | verified first-party events (`inbound_message`, replies, STOP) | [T] against a disposable DB with a mock transport; no live Twilio connected; **off** until `WOS_SIGNAL_INGEST=on` |
| Own web form | `p3-web-form-signal` path | `contact_form` events, **always unverified** | [T] never counted as verified, never authenticates a person |
| NOAA SPC storm reports | `scout/spc.ts`, `storm-sync.ts` | public area events (hail/wind) for a reviewed service area | [V] real public feed, runs only for tenants with a reviewed Scout profile (needs `DATABASE_URL_ADMIN`) |
| Building permits | `lead-engine/sources/permits.ts` | public permit rows | [V] adapter exists; **inert** until the operator sets `WOS_PERMITS_FEED_URL` to a public feed; rows for the wider kinds only insert after proposed 0046 |
| Pest, solar fit, broadband gap, reactivation | `lead-engine/sources/*.ts` | normalized signal batches | [V] adapters present; same 0046 dependency for storage of the wider kinds [U] |
| Mailbox sync (own inbox) | inbox sync worker | authenticated-mailbox events | [V] exists; not part of Phase 5 |

## Planned only (named in the ICP schema, no connector)
`public_procurement`, `public_registry`, `referral` and the public signal kinds `construction_project`, `business_expansion`, `new_location`, `new_registration`, `hiring`, `announcement`, `area_indicator` exist as **vocabulary** in `intelligence/icp.ts` so an owner can state a preference. No code fetches them. [V]

## What Phase 5 changed
- Public records are evaluated as **need indicators** capped at 45 intent and never as first-party intent, never consent, never Hot [T] (`intelligence-evaluate`, benchmark E1).
- The DB pipeline's snapshot does **not** read public records yet (`publicRecords: []` in `snapshotToRequest`): scenario B (public-only) is demonstrated at engine level only. [U] Wiring a public-record store is a follow-up and needs 0046 or an equivalent reviewed table.

## Compliance position
No purchased lists, no scraping, no social harvesting, no contact enrichment. A discovered business with no first-party contact has contactability evidence only from what the owner already holds; authorization to contact is never inferred from discovery. [V]

## Gaps for an elite finder [U]
Geocoded permit/registry connectors with documented terms of use; a reviewed public-record table; de-duplication of a public record against an existing customer; per-source terms review by counsel. None are claimed built.
