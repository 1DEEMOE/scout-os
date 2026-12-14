# Canonical evaluation contract (S8–S19)

Pure, deterministic, explicit `asOf`; no clock, no I/O, no model call, no industry names. Code: `packages/core/src/intelligence/{config,evaluate,icp}.ts`. Config id `intel.config.v1` is part of every fingerprint.

## Outputs
fit (0–100 or null), intent (0–100), contactability (0–100), overall = 40% fit + 45% intent + 15% contactability (null fit renders overall unknown), confidence (high|medium|low), data coverage (0–1), priority (1–10), classification, suppression (independent flag), next-action recommendation, explanation, evidence used / not counted.

## Classification precedence (first match wins)
1. **UNQUALIFIED** (terminal): lifecycle terminal, a non-retracted `rejection` event, an ICP exclusion, or fit < `minIcp`.
2. **NEW**: fit unknown (no usable reviewed ICP or no attribute evidence).
3. **HOT**: fit ≥ 60 AND intent ≥ 60 AND a fresh (≤ 7 days), verified, live-provider-timed first-party request AND confidence high AND identity verified/staff_confirmed AND no suppression.
4. **WARM**: intent or fit above warm thresholds without meeting Hot.
5. **NURTURE**: everything else qualified.
Suppression never changes the classification; it blocks channels (below).

## Intent rules
Contact activity we initiate gives zero intent. Unverified first-party aggregate capped at 40; public need indicators capped at 45; non-fresh evidence reliability 0.4; decay by age; reconciliation/historical replay never counts as fresh. [T]

## Confidence and coverage
"high" only when fresh verified intent AND fit coverage ≥ 0.5 AND identity ok. Coverage = share of ICP dimensions with evidence; low coverage shrinks fit toward neutral. [T]

## Priority 1–10
Uses fit, value potential and public relevance only; never contact/suppression state. [T]

## Suppression and next actions
Suppression is per channel. A suppressed channel is blocked for every purpose; `do_not_contact` only when no channel is authorized. The recommendation is recomputed against live suppression on read. No recommendation sends anything. [T]

## ICP
`IcpProfileSchema` (strict zod). Natural-language drafting returns `{available:false}` unless a model is configured; a draft is always `ai_assisted`, status `draft`, unreviewed, and unusable for scoring until a named reviewer approves. Unknown attributes are unknown, not mismatches. [T]

## Ledger and fingerprint (0053)
Append-only `intelligence_evaluations` per prospect (RLS forced; tenant_id from session; worker-only writes through SECURITY DEFINER functions). Fingerprint = hash of (config id, ICP hash, normalized evidence set, asOf bucket rules, identity state); a duplicate fingerprint is not re-recorded ('duplicate'). Determinism tests: same input ⇒ byte-identical output across 100 runs and shuffled event order. [T]
