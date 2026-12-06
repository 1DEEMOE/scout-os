# Synthetic benchmark and shadow comparison (S24–S25)

Expectations were written before running (`packages/core/test/intelligence-benchmark.test.ts`, E1–E10). 2400 synthetic cases, seed 20301 (`benchmark-results.json`): p50 0.098 ms, p95 0.213 ms, **false-Hot 0**. These are engine-only synthetic numbers, not business metrics.

## Expectation revision (disclosed)
E2 originally expected `do_not_contact` after any single-channel suppression. The engine kept an unsuppressed authorized channel usable. I judged the engine correct (suppression is per channel, S21–S23) and revised the expectation: the suppressed channel is blocked for both purposes; `do_not_contact` only when no channel is authorized. The change is documented in the test header. This is a revision made after seeing a failure and is flagged for the reviewer.

## Shadow comparison
`WOS_INTELLIGENCE_SHADOW` (default off) runs `shadowCompare`, read-only, between the legacy lead-engine classification and the canonical one; `summarizeShadow` reports agreement and disagreement without migrating history. No production scoring is activated. [T]
