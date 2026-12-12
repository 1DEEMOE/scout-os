# Feature batch 6 — "Intelligence Layer" (2026-12-12)

Order: PM directive after the §32 master-prompt assessment — raise Autonomous
acquisition (6), Live data sources (5) and Proprietary data advantage (6)
toward 8s across the board. Execution vehicle: the master spec's own §§8–22.

## Milestones

### M18 — Qualification model (§9 demand classes, §12 scoring, §13 temperatures)
- `lead-engine/qualify.ts`: the 7 demand classes (direct_demand … unverified),
  the three-dimension score (icpFit 40 / buyingIntent 45 / contactability 15),
  the 5 temperatures with the hard rules: a directory listing is never demand,
  fit without intent is never hot, hot requires a PERMITTED channel
  (contactability ≥ 75 — engaged-only at 60 does not pass).
- Wired into `runEngineScanTx`: every scanned opportunity carries
  `explanation.qualification` (nested — `qualification` on the row belongs to
  the human Q&A lifecycle). `readQualification` validates the payload.
- 16 tests pin the classification, weight math, suppression zeroing, priority
  bounds (1–10), the never-hot rules and junk refusal.

### M19 — Next Best Action + research summaries (§19, §15)
- `lead-engine/nba.ts`: the 9 NBA actions, one per opportunity with its `why`
  and urgency; `buildResearchSummary` separates facts / inference / unknowns.
- Explanation gains `nba` and `research` on every scan.
- 7 tests: terminal states take no action, hot needs a channel, warm verifies
  or reviews, nurture monitors (research_partner only at icpFit ≥ 85).

### M21 — Source registry truth (§8, §17)
- Every source documents `freshness` and `coverage` alongside license,
  usage rights, confidence and limitations.
- `sourceRegistryStatus`: per-workspace operational / needs_configuration
  (names the missing env key) / off (names the flag). Surfaced in the tRPC
  router (`leadEngine.sourceStatus`) and the setup page's "Acquisition
  channels" card.
- Tests: registry completeness, per-workspace status transitions, role and
  tenant gates.

### M20 — Outcomes ledger, attribution origins, versioned ICP (§10, §21, §11, §22)
- `lead-engine/outcomes.ts`: 11 outcome kinds, 4 honest origins
  (generated / assisted / imported / organic), tier-0 audited, interim
  `memory_records` storage (`out:` scope) until the proposed table is
  approved. `listOutcomes` staff-only; `outcomeOriginMix` answers "how much
  did the engine actually originate?" without inflating.
- Hooks wired inside existing transactions (best-effort: the primary action
  never fails because the ledger did):
  - `ingestLeadCore` — a brand-new inbound contact records exactly one
    ORGANIC inquiry; dedupe hits and STOP keywords never double-count.
  - Commerce public accept → `estimate_accepted`; decline → `rejection`;
    `markEstimatePaid` → `revenue`. Origin: `assisted` when the estimate
    carries a leadId, `organic` when the relationship predates the engine.
  - The engine stamps `explanation.origin` at scan time: `assisted` for
    CRM-linked prospects, `generated` otherwise.
- `lead-engine/icp.ts`: versioned ICP — immutable `icp:v:<n>` records behind
  an `icp:current` pointer, managers-only `saveIcp` (flag-gated, rationale
  required, tier-1 audited), `icpHistory`, and `suggestIcpAdjustments` —
  READ-ONLY proposals derived from the outcomes ledger, each with its
  evidence basis; nothing auto-applies.
- tRPC: `outcomes`, `outcomeOriginMix`, `icp`, `icpHistory`, `saveIcp`,
  `icpSuggestions`.
- 14 tests + origin assertion on the engine scan test.

### M22 — Autopilot (§18)
- `lead-engine/autopilot.ts`: `runAutopilotPass` — one bounded pass over
  open opportunities. Gates run first: lead_engine flag, the GLOBAL PAUSE
  SWITCH, the reviewed-profile requirement. Only HOT opportunities whose NBA
  is `respond_to_request` are candidates. Hard cap of 5 cards per pass
  (default 3); a prospect is never re-approached within 72 hours; a pending
  card never stacks. Every card's payload binds the plan it was prepared
  under: pack id, engine-config timestamp, ICP version, reviewed-profile
  timestamp. Skipped candidates are counted by reason — nothing hidden.
- The pass PREPARES tier-2 approval cards; it never sends. The choke point
  is `fulfillFirstTouchApproval` (wired into `decideApproval`): it re-runs
  the first-touch gate and `sendSmsGuarded` at the send boundary — a card
  approved after consent was revoked sends nothing and audits why. A sent
  first touch moves the opportunity to `engaged`.
- `STATE_TIMEZONE`: state-majority IANA zones (Arizona keeps its no-DST
  zone); unknown states fail closed — quiet hours are never guessed.
- `runAutopilotAllTenants` + worker tick (`WOS_AUTOPILOT_SECONDS`, default
  1h, min 5m): autonomy without a click — one system pass per flag-on
  workspace, per-tenant errors contained, disabled without
  `DATABASE_URL_ADMIN` like the other platform scanners.
- 11 tests, including the consent-revoked-after-prep boundary block and the
  generated-vs-assisted origin split on scanned opportunities.

## Storage note
Autopilot markers (`auto:touch:*`), the last-pass summary (`auto:last`),
outcomes (`out:*`) and ICP versions (`icp:*`) live in `memory_records`
interim storage. Proposed SQL for `lead_outcomes` and `lead_icp_versions`
tables is a Batch 7 candidate — Darian reviews all SQL personally.

## Gate
See `QUALITY_GATE.md` — batch 6 section: lint 0, typecheck 0 (3 packages),
**1643/1643** unit+integration (4 skipped, baseline-consistent),
**521/521** endpoint-isolation checks, **91/91** RLS isolation,
production build PASS.
