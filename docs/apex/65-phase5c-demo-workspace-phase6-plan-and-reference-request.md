# 65. Owner demo workspace plan, AscendTaxes reference request, Phase 6 execution plan

Nothing in this document is built or deployed. It is a plan for approval.

## 1. Owner demo workspace (synthetic, clearly labelled)
Purpose: let you walk the product on a private preview without real data. Every record carries a visible "Synthetic demo data" label; the workspace name ends with "(synthetic)", like the existing e2e workspaces. **Nothing here is ever presented as real customers, acquisition results or revenue.**

| Area | Synthetic content | Source of truth |
|---|---|---|
| Command Center | the existing chat-first home with the MOCK model banner | existing seed |
| Live Opportunity Engine / Opportunity Radar | a handful of invented businesses, each marked "synthetic", with relevance signals shown and "not verified intent" | discovery tables (migrations 0056 to 0059, needs review) |
| Business research | invented profile for an invented business | existing research tables |
| Acquisition Autopilot | configuration visible, send controls off, no live communication | existing |
| Revenue Intelligence | derived only from the synthetic deals/invoices below, labelled as such | existing |
| Customers | the e2e-style "Synthetic Customer A/B/C" set plus a few more | `apps/web/e2e/seed.ts` approach |
| Inbox | a few synthetic conversations with saved, not-sent drafts | existing |
| Jobs, Quotes, Dispatch | synthetic jobs on today's date across two crew members | existing |
| Invoices | synthetic invoices with status only (the page records no payment amounts) | existing |
| Reviews | synthetic requests plus a clearly fake review link (`example.test`) | existing seed |
| Settings, onboarding | default values; onboarding shows the acquisition-source step | existing |

Rules: loaded only by the seed command against the preview database after migrations; no real names, emails, phones or addresses; reserved test domains (`example.test`) only; reproducible so it can be wiped and reloaded.

## 2. AscendTaxes reference (the intended design direction)
I have **not inspected AscendTaxes in this phase and make no claim of alignment with it.** To compare honestly I need the minimum of one of:
1. authorized screenshots of the key AscendTaxes screens (dashboard, a client page, a form, mobile view, light and dark if both exist), or
2. authorized read access to the repository `1DEEMOE/ascendtaxes` (read only, only the design tokens, shared components and a few page files).

Staging does not wait on this. After receiving it I would produce a short token-by-token comparison (type scale, spacing, radius, colour roles, component patterns) and list differences; I would change only what you approve.

## 3. Phase 6 execution plan: premium public website
Anchor message: **"Your next customer shouldn't be a guessing game."** Centrepiece: the Live Opportunity Engine. Ground rules: market only what is operational today; anything MOCK or unavailable is labelled "coming" or omitted; **no fabricated testimonials, customer counts, acquisition results or revenue figures**; "Nodwright" trademark search is still outstanding before public use.

| Step | Deliverable | Gate |
|---|---|---|
| 6.0 | Capability truth table: what is live, mock, planned (from this repo's behaviour) | owner review |
| 6.1 | Information architecture and copy outline: homepage, product experience, industry pages, pricing, signup journey, demo, trust/security | owner approves outline |
| 6.2 | Homepage hero and Live Opportunity Engine story using only real product screens (synthetic data labelled) | owner approval |
| 6.3 | Industry pages (HVAC, roofing, auto glass first) drawn from the industry research doc 61, no per-industry gradient systems | owner approval |
| 6.4 | Pricing page: **needs your pricing numbers** (not guessed) | owner supplies numbers |
| 6.5 | Signup journey tied to the real registration flow and email verification | security review |
| 6.6 | Demo experience on the synthetic workspace | staging approved |
| 6.7 | Trust and security presentation: only claims backed by tests/docs; no certifications claimed | review |
| 6.8 | Mobile conversion pass, accessibility pass, performance budget | tests |
| 6.9 | Launch checklist: trademark, legal pages, analytics consent, domain | owner |

Out of scope until you approve each step: publishing anywhere, any domain change, any ad or outreach.
