# 91 — Canonical capability map (proposed ownership)

Basis: module inventory of `packages/core/src` (+ migrations) on the integration branch. Ownership below is a **proposal for owner review**; nothing was removed or moved. "Disconnected" = built, not yet wired into the customer journey (Convergence B target).

| Capability | Canonical owner (module) | Duplicates / overlaps found | Status |
|---|---|---|---|
| Auth, sessions | apps/web auth + `org/` (main's onboarding/auth UX, #27) | none new; branch UI touches same files (batch 7 conflicts) | implemented (main) |
| Workspaces / tenancy | `org/`, RLS `app_current_tenant()` | none; every new table must follow FORCE RLS (9 tables flagged in doc 89) | implemented |
| Business profile | `onboarding/` + `industries/` | branch adds `industries/elite`, 12 files; main edited `onboarding/quickstart` (batch 4 conflict) | partial |
| Industry onboarding | `onboarding/` + `demand/supply.ts` (parse + confirm what was read) | two parsers: quickstart vs `demand/supply` | disconnected |
| Lead Finder | `intelligence/finder-service` + `lead-engine/` | overlaps `discovery/` ranking | implemented, partly wired |
| Scout | `scout/` | overlaps `discovery/radar` | implemented |
| Live Opportunity Engine | `lead-engine/` (30 files) | Project Demand index/match (`demand/`) is a second matcher unless integrated | **integration target** |
| Project Demand (client search) | `demand/` (26 files) | must feed LOE/Lead Finder, not a second engine | tested standalone; disconnected |
| Source intelligence | `demand/source-intel.ts`, `discovery/` sources | two source registries (`demand/sources`, `lead-engine` sources 0047) | duplicate, reconcile |
| Research / enrichment | `discovery/` | none | implemented |
| CRM | `crm/` | `demand` has its own "crm_convert" action only; no second CRM | implemented |
| Acquisition Autopilot | `discovery/autopilot*` | `demand/acquisition-matrix` is strategy data for it | implemented, partly wired |
| First-party signals | `signals/` + `speed/missed-call` | quote forms, missed-call, referrals exist as separate paths | implemented, disconnected from LOE |
| Identity resolution | `identity/` | none | proposed (0052–0055) |
| Communication authorization | `compliance/authorization`, `gateway`, `ledger-*` | single gate; comms tests deferred (batch 5) | implemented, tests deferred |
| Suppression | `compliance/ledger-*` + `demand/suppression` (resolver) | **4 stores**: `suppression_list` (applied), `platform_mail_suppressions` (0025), `communication_ledger` (0050), `demand_suppressions` (0060) | duplicate; plan in doc 92 |
| Revenue intelligence | `finance/`, `reports/`, `billing/` | none identified | implemented |
| Operational (jobs, invoices, reviews, inbox, chat, front-desk) | respective modules | none | implemented (main) |

## Incompatible contracts to resolve in batch 4
`org/service` (main + branch both edited), `crm/service`, `speed/service` (+ `recordCommunicationConsent` export), mail-sender port shapes (`getMailSender`, SMTP/Postmark vs main), SMS port purpose field (`OutboundSms.purpose`).
## Disconnected interfaces (input to Convergence B)
Client Search Engine → LOE; first-party signals → LOE; onboarding profile → `demand/supply`; strategy output → Autopilot; opportunity → CRM conversion.
