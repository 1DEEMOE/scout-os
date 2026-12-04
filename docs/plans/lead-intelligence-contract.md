# Lead intelligence contract (v1)

One contract shared by discovery, scoring, API, dashboard and automation. Source of truth in code: `packages/core/src/lead-engine/intelligence.ts` (rules), `intelligence-wiring.ts` (scan bridge), `finder.ts` (filter/rank). Stored per lead at `opportunities.explanation.intelligence` (`version: 1`, additive; older readers ignore it).

All scores are **heuristics for prioritising attention, not probabilities of closing.**

## Data flow
Discovery (source rows) -> Normalization (`evaluateMatch` maps source kinds to intelligence signal kinds) -> Entity (the prospect row is the stable identity; duplicates are an entity problem, never a classification) -> Signal collection (stable observation ids, dedupe by id) -> Scoring -> Classification -> Lead Finder.

## The one classification (exactly five)
| Class | Meaning |
|---|---|
| hot | Fit >= 60, intent >= 60, a verified, still-fresh signal of CURRENT intent (direct, behavioural or engagement; never a public record, never `past_customer` history), evidence confidence high |
| warm | Fit >= 45 and intent >= 25, **and** (fit coverage >= 50% or verified intent) |
| nurture | Relevant but no meaningful current intent, or too little known to call it warm |
| new | Fit cannot be evaluated yet (nothing known) |
| unqualified | Lifecycle negative (rejection, closed business, disqualified), exclusion rule hit, or fit below minimum |

Thresholds and weights are configurable per industry (`IntelligenceConfig`). Defaults are starting points, not truths.

## Separate indicators (never merged)
- **ICP fit (0-100)**: weighted known dimensions, **shrunk by coverage** (`x (0.4 + 0.6 x coverage)`), so one favourable fact is not a perfect fit. Unknown is skipped, never guessed.
- **Intent (0-100)**: noisy-or over counted signals. Each = base weight x freshness factor (per-signal durability) x reliability (verified 1.0, unverified 0.4). Public-only intent is capped (default 45). Demo, duplicate and future-dated signals are excluded and listed with the reason.
- **Contactability (0-100)**: verified channels, recorded consent, prior engagement, data age. **Not permission to contact.**
- **Overall opportunity (0-100)**: 40% fit, 45% intent, 15% contactability by default (configurable).
- **Evidence confidence** (high/medium/low): verified, fresh evidence plus enough fit information.
- **Data coverage (0-100)**: share of fit and contact information actually known.
- **Priority (1-10)**: `round(overall/10)` clamped into the class range (hot 8-10, warm 5-7, nurture 2-4, new 1-4, unqualified 1). A separate indicator that can never disagree with the class.

## Live overlays and human decisions
- A suppression added after the last scan is overlaid at read time (`overlaySuppression`), so the UI never says "follow up" for a suppressed person while waiting for a rescan.
- A lead a person disqualified always displays as unqualified, whatever its stored class.
- County-only location matches use a fixed fit value of 0.5 (same county, no exact distance). This is a documented rule, not a measurement.

## Independent states
- **Suppression** (unsubscribe, do-not-contact, invalid contact, suppression list) is `suppression.blocked`. It does not change classification and it zeroes contactability and the next action says do not contact. Automation must check it; scoring never grants permission.
- **Duplicates** are resolved by entity identity (the prospect row / future entity resolution), not by a lead class.
- **Legacy leads** with no intelligence block display as NEW / "not yet evaluated" until a scan evaluates them. Nothing is guessed.

## Missing data rules (tested)
Unknown never raises a score. Thin fit data blocks hot and (without verified intent) warm. No signals means intent 0.

## Superseded, not removed
- `scoreEngineMatch` 0-100 (storm proximity) stays and still gates lead creation (`minScore`). The UI labels it as such.
- `leadTemperature` (PR #23, hot/warm/cold) stays exported but is **no longer used by the UI**; the five classes replace it so there is one system.
