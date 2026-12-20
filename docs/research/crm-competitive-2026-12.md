# CRM competitive scan — 2026-12

**Purpose.** Tell us what to mimic (clean-room) and what to deliberately skip so Nodwright is the best CRM/OS for its price — the under-promise/over-deliver option for home-services SMBs, in its own lane.

**Method.** Public documentation and pricing pages plus dated third-party analyses, read 2026-12-04. **REA boundary:** the owner's "Reverse Engineer Anything" MCP tool (github.com/morluto/rea, MIT) was reviewed for its method only. Its repo rule is ours: it may inspect *our own builds* for debugging; it is never run against competitors' non-public artifacts (source, bundles, binaries, network traffic). Everything below is public information. **Clean-room rule:** we mimic features and ideas — never code, UI, copy, or trademarks.

**Confidence labels.** `[verified]` = vendor's own page or catalog read by a dated source. `[approx]` = third-party analysis; directionally right, may drift.

---

## The matrix

| Vendor | AI story | AI pricing (Dec 2026) | Base price | Lead-gen story |
|---|---|---|---|---|
| **Salesforce** (Agentforce) | Agents acting on CRM data, Flow, voice; MCP client GA 2026-04 | `$2/conversation` legacy; Flex Credits `$500/100k` (~$0.10/action, $0.15 voice); `$125/user/mo` add-ons; `$550/user/mo` Max; `$2/resolution` Help Agent (2026-07) `[verified]` | Service Cloud $25–$550/user/mo `[verified]` | Hunter outbound agent (GA 2026-11); lead scoring via Einstein predictive layer `[approx]` |
| **HubSpot** (Breeze) | Breeze Assistant free; Customer + Prospecting agents; "Data enrichment" (ex-Clearbit) | Credits `$0.01` each; Customer Agent `50cr=$0.50/resolved conversation`; Prospecting Agent `100cr=$1.00/lead` (outcome pricing 2026-04); 500/3,000/5,000 credits included Starter/Pro/Ent `[verified]` | Core Seats $20 Starter / $50 Pro / $75 Enterprise; Pro hubs ~$500–$890/mo `[verified]` | Prospecting agent recommends outreach per lead; buyer intent via reverse-IP (companies, not named people); standard enrichment consumes no credits `[verified]` |
| **Pipedrive** | AI Sales Assistant; Pulse insights | bundled per seat `[approx]` | Lite `$14` / Growth `$39` / Premium ~`$59` / Ultimate `$79` per user/mo annual `[verified]` | LeadBooster add-on (chatbot, web forms, Prospector DB); Leads Inbox holds cold leads off the pipeline; **deal rotting on every plan, incl. Lite** `[verified]` |
| **Zoho** | Zia assistant | bundled in Enterprise+ `[approx]` | ~$14–$52/user/mo `[approx]` | Zia predictions, enrichment `[approx]` |
| **Freshsales** | Freddy AI | Pro+ tiers; agent sessions priced (~$49/100 sessions) `[approx]` | ~$9–$59/user/mo `[approx]` | Freddy lead scores `[approx]` |
| **monday CRM** | AI blocks | bundled `[approx]` | functional start ~$28–33/user/mo (3-seat min) `[approx]` | boards + automations `[approx]` |

Sources (all read 2026-12-04): coworker.ai/blog/salesforce-agentforce-pricing (2026-11-19, Salesforce page checked 2026-11-03); open.cx/blog/agentforce-pricing (2026-11-16); pluno.ai (2026-11-24); workagent.ai/breeze-intelligence-pricing (HubSpot catalog read 2026-09-24); hackingdemand.com/blog/what-is-hubspot-breeze (2026-07-21); stackswap.ai/hubspot-breeze-credits-explained (2026-05-18); jaymountconsulting.com (2026-09-29, updated 2026-11-02); delveant.com/blog/pipedrive-pricing (2026-03-31); emailtooltester.com Pipedrive pricing (2026-03-25); close.com/blog/close-vs-pipedrive-2026 (2026-07-29); engagebay.com Pipedrive pricing (2026-02-19); skillmammoth.com (2026-12-02).

## What they do that matters — and our answer

**1. AI agents are priced per outcome or per action — and buyers hate the meter.**
Salesforce's `$2/conversation` "immediately priced out nonprofits, SMBs, and any organization without a large AI budget" (SaaStr, via myaskai 2026-09-26). KeyBanc's 2026 checks: consumption pricing is "harder to budget for than seat-based" (coffee.ai 2026-07-21). HubSpot unified credits in 2025 then pivoted to *outcome* pricing in 2026 ($0.50/resolution, $1.00/lead) because action-meters confused buyers.
**Our lane:** agents are part of the workspace, not a metered add-on. Every agent action passes an approval gate (tier 0–4), is logged with hash-chained audit, and external sends always wait for a human. Pricing stays per-workspace and predictable. That is the "under-promise, over-deliver" position: we never sell the meter, we sell the guardrails.

**2. Stale-deal visibility is table stakes.**
Pipedrive's deal rotting ("deals that have been idle for too long", cards turn red) ships on the $14 Lite plan. Nobody else needs to win this — it's cheap and loved.
**Shipped (batch 3):** `deal_health` flag — stale/staleDays computed on read from the deal's own updatedAt; per-org threshold 1–90 days, manager-set, audited. No stored health column, nothing to drift.

**3. Lead routing + dedupe hygiene are SMB-musts, hidden in mid tiers elsewhere.**
Pipedrive gates two-way email sync and automation behind $39 Growth; duplicate merging is Lite. HubSpot's routing/enrichment needs a $20 Core Seat plus credits for the interesting parts.
**Shipped (batch 3):** `lead_assignment` (ordered rules on source/domain → round-robin pool → fallback; web-form deals inherit the owner; idempotent, never overwrites a manual change) and `contact_dedupe` (deterministic phone-key duplicate groups — no black-box scores; reversible merge links, deals move, notes follow, undo restores exactly).

**4. Enrichment/lead-gen is where they over-promise.**
HubSpot buyer intent is reverse-IP company identification — "HubSpot's own materials don't claim to surface personal emails or direct-dials" (datamagnet 2026-09-28). Salesforce Hunter is GA 2026-11 and needs the whole platform underneath.
**Our lane:** Nodwright's lead generation is *storm- and signal-driven* for home services (SPC storm sync, weather drafts with consent notes, missed-call text-back, review capture) — leads competitors' B2B databases can't produce, because they don't know a hailstorm hit this roofer's county last night. Approval-gated outreach (tier 2) means we never spam on the customer's behalf. Best lead generator *for this vertical*, not a Clearbit clone.

## Deliberately NOT mimicking

- **Consumption/credit pricing.** Confuses SMB buyers; invites bill shock; contradicts "under-promise, over-deliver."
- **Autonomous external sends.** Every competitor lets agents email prospects unattended at some tier. We keep tier-2 human approval — it's why a small business can trust us with their reputation.
- **Bloated tier gating.** No "pay $25 more/seat to unlock email sync" games. Flags default OFF for stability, not for upsell.
- **Reverse-IP "intent".** Thin data dressed as intent; privacy headache; not our vertical.
- **Their brands, copy, UI.** Clean-room always.

## Gap audit (post batch 3)

| Capability | Salesforce | HubSpot | Pipedrive | Nodwright | Status |
|---|---|---|---|---|---|
| Pipeline board + weighted forecast | ✔ | ✔ | ✔ | ✔ | shipped (0027 interim) |
| Stale/rotting deal flags | ✔ | – | ✔ all plans | ✔ | **shipped (batch 3)** |
| Lead routing / round-robin | ✔ | ✔ ($Pro) | ✔ ($39+) | ✔ | **shipped (batch 3)** |
| Duplicate review + merge | ✔ | ✔ | ✔ all plans | ✔ | **shipped (batch 3)** |
| Web lead capture form | ✔ | ✔ | LeadBooster add-on | ✔ | shipped (0027 interim) |
| Contact 360 / timeline | ✔ | ✔ | ✔ | ✔ | shipped |
| AI agents w/ approval gates | ✔ ($125/seat + credits) | ✔ (credits) | – | ✔ | our lane, shipped |
| Storm-driven lead gen | – | – | – | ✔ | our lane, shipped |
| Email finding / phone reveal | ✔ | partial | Prospector | – | deliberately not |
| Marketing automation / drip | ✔ | ✔ | – | – | next candidates |
| Multi-pipeline | ✔ | ✔ | ✔ | – | next candidates |
| Email sequences | ✔ | ✔ | $39+ | – | next candidates |

## Batch-4 candidates (ranked)

1. **Email sequences** (every competitor gates them at ~$39+/seat; draft-with-approval fits our tier model).
2. **Multi-pipeline** (Pipedrive strength; cheap on top of the 0027 model).
3. **Lead scoring refresh** (ours is heuristic; competitors charge real money for predictive scores — but only with volume data; keep explainable).
4. **Intent-style signals, done our way:** storm + review + missed-call triggers deepened (more weather event types, county-level targeting), never reverse-IP.

*Reviewed by Darian before any of these ships. Prices here are dated 2026-12-04 and must be re-checked before any public comparison page uses them.*
