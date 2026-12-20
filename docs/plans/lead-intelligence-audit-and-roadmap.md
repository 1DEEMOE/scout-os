# Nodwright Lead Intelligence: audit and roadmap

Scope rule from the owner: **additive only**. Nothing existing is replaced or removed. New work sits beside current scoring, packs and sources.

Status key: BUILT (executed tests), PARTIAL, MISSING. "Not independently verified."

## 1. Capability matrix vs the master directive

| Area | Status | Where / notes |
|---|---|---|
| Industry packs (roofing, auto glass, HVAC, pest, solar, telecom, generic) + owner-built custom packs | PARTIAL | `lead-engine/packs`, `custom-packs.ts`. Custom packs can only reweight the 8 built-in signal kinds. |
| Signal sources (NWS/SPC storms, permits, broadband, pest, solar, reactivation) | PARTIAL | `lead-engine/sources`, SSRF-guarded fetch. Permit feeds are operator-supplied URLs. |
| Heuristic 0-100 score with explanation | BUILT | `scoring.ts` (unchanged) |
| 1-10 temperature, hot/warm/cold | BUILT | `temperature.ts` (PR #23) |
| **Separate ICP fit / Intent / Contactability scores, overall, confidence, hot/warm/nurture/unqualified/new** | **BUILT (core)** | `intelligence.ts` + 29 tests. Not yet wired to the UI or stored. |
| Intent freshness decay, per-signal durability, public-signal cap, negative signals | BUILT | `intelligence.ts` |
| Plain-language ICP wizard (AI) | MISSING | Needs the Anthropic key (owner-set secret). Build with a clearly labelled mock until then. |
| Free public connectors: business registries, OpenStreetMap, licensing directories | MISSING | Each needs a licence/robots/terms review first. Not testable from the build sandbox (network allowlist). |
| First-party intake: web forms, quote requests, calls, messages, CSV | PARTIAL | CSV import with attestation, CRM, front office exist. Web-form/quote intake into intent signals not wired. |
| Behavioural signals (page visits) | MISSING | First-party, consent-compliant tracking only. Cannot identify anonymous visitors. |
| Entity resolution / dedupe | PARTIAL | `crm/dedupe`. Needs conflict-preserving source reconciliation and provenance per field. |
| AI lead research with fact/observation/inference/unknown labels | MISSING | Needs AI key; never invents revenue, headcount, contacts, intent. |
| Natural-language search with visible filters | MISSING | |
| ICP learning from outcomes (with approval) | MISSING | Needs outcome data from a pilot. |
| Outreach, consent, suppression, audit, tenant isolation | BUILT | Existing approval tiers and RLS; unchanged. |
| Attribution analytics | PARTIAL | `report.ts`; no per-source/per-temperature conversion yet. |

## 2. Hard constraints that shape the roadmap
- No paid services or purchased lead lists. Free public data and first-party data only. Free data is thinner than what incumbents sell; expect smaller, higher-signal lists.
- AI steps (ICP wizard, research, NL search) need the owner's Anthropic key. Until then they run in labelled mock mode.
- A public record is not consent to market. Discovered prospects are never auto-messaged.
- Nothing is labelled hot without verified recent intent. Enforced and tested in `intelligence.ts`.
- Pricing is the owner's decision.

## 3. Phases (each ships separately; earlier phases are not destabilised)
1. **Foundation**: wire `evaluateLead` into scans (store three scores + contributions, no migration needed first via memory_records; proposed SQL after review); ICP schema; evidence/provenance on every signal; dashboard with the three scores.
2. **Intent**: first-party intake (web form, quote request, inbound call/message, replies) writing `IntentSignal`s; per-industry decay config; hot/warm/nurture views.
3. **AI + discovery**: ICP wizard (mock until key), NL search, OSM + state registry connectors after licence review, dynamic packs.
4. **Activation**: front office integration, workflows, attribution.
5. **Scale**: more connectors and packs.

## 4. Risk register (top)
- Free-source coverage varies by state/city; some feeds forbid commercial reuse. Mitigation: per-connector licence record, off by default.
- Over-promising "any industry": discovery quality depends on public data existing for that industry. The UI must show coverage honestly.
- Score trust: heuristics, not probabilities; labelled as such.
- Tracking/privacy: behavioural signals only with the business's own authorised first-party analytics.
