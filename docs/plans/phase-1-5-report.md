# Phase 1.5 report: intelligence integration and Lead Finder

Status words: DONE (executed evidence), PARTIAL, NOT DONE. Nothing here is independently verified until the review section says so.

## What is done
- Canonical contract (`lead-intelligence-contract.md`); PR #23 hot/warm/cold superseded in the UI by the five classes; 1-10 priority kept as a separate indicator that always agrees with the class.
- Scan integration (`engine.ts` + `intelligence-wiring.ts`): every lead the scan creates or updates gets an intelligence block. Stale evidence loses influence on rescans (lead re-evaluated with no signals, history kept). Rescans are idempotent (same ids, same scores).
- Lead Finder: five-class tiles, filters (class, industry, location, fit, intent, contactability, overall, signal freshness, source, contact status), ranking by class then priority then intent (not by fit), pagination, empty states, mobile cards, detail view with a score breakdown and chronological evidence timeline, excluded-signal list.
- Legacy and demo leads show "not yet evaluated" instead of an invented class.

## Evidence (commands actually run)
- Unit/integration: `vitest run --no-file-parallelism` over the whole repo: 1499 tests; 1498 passed and 1 failed (design-token rule rejecting my one-off font size), fixed and re-run green (`type-scale.test.ts` 3/3). New files: lead-intelligence (42), lead-intelligence-scan (9), lead-finder-query (11).
- Lint and typecheck (all packages): clean.
- Browser (Playwright, installed Chrome, production build): full e2e suite 57 passed; after the last class change, `lead-intelligence.spec.ts` + `scout.spec.ts` re-run on a fresh build: 4 passed. Screenshots reviewed by eye; they led to fixes (warm inflation, a competing score on the detail page, cramped table).
- Independent review: a separate agent that had not seen the work reviewed the diff and found 11 issues (hot reachable via past-customer plus public data, stale suppression, disqualified leads keeping their class, repeated query params crashing the page, silent 500-row truncation, N+1 and needless rewrites in the rescan, NaN configs, order-dependent scoring, accessibility gaps, vacuous tests). All important ones were fixed and covered by new tests. Its report is not a certification: it was an AI reviewer working read-only on the diff, and it did not run the tests or the browser.

## Database impact
None applied. The intelligence block is stored inside the existing `opportunities.explanation` JSON (`version: 1`). No new tables, columns or migrations in this PR. First-party signal events need a table (proposed, below); it is not written or applied.

## Security and privacy findings
- Scores never grant permission. Suppression is an independent flag shown on every row and in the next action; it zeroes contactability. Public contact details are labelled as not consent.
- Tenant isolation: the scan runs inside the tenant transaction; a two-org test shows no cross-visibility. No new endpoints, so no new authorization surface.
- Demo data is excluded from scores and labelled.
- Suppression now shows live (overlay at read time). There are no automation hooks yet, so "automation must check suppression" remains a rule for the next phase, not a tested guarantee.
- Open: `verified` for public records means "official record exists", not "intent verified". Public evidence is capped, so it cannot make a lead hot.

## Remaining blockers and NOT DONE
1. **First-party signal ingestion** (forms, quote requests, calls, replies, authorized behaviour): NOT DONE. Without it no lead can reach Hot today, by design. Needs a proposed table (`lead_signal_events`: id, tenant, prospect, kind, at, source, verified, consent context, evidence ref, status, idempotency key unique per tenant) and rollback, for the owner's SQL review.
2. **ICP wizard**: NOT DONE. Needs the owner's Anthropic key for live mode; until then it must show a labelled demonstration mode.
3. Entity resolution beyond the current prospect identity, free public connectors (licence review), AI research, natural-language search: NOT DONE (see the audit roadmap).
4. Industry and business-type facts are unknown for imported prospects, so fit coverage tops out near 45% on storm-only data. That is why they are Nurture.
5. The migration 0046 CHECK (not applied) still limits non-roofing packs in a real database; pack scoring is tested purely.

## Recommended next phase
First-party signal ingestion (proposed SQL for review, idempotent events, tenant isolation, suppression override), then the ICP wizard in labelled demo mode, then more entity data so fit coverage rises.
