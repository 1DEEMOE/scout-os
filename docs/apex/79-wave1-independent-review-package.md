# 79. Project Demand Wave 1: independent review package

**Wave 1 is not independently verified.** This package exists so a reviewer who did not write the code can verify or refute it. The author (the implementing agent) must not label its own checks as acceptance.

## 1. What is under review
- Branch `project-demand/wave-1`, based on `4343892`. The reviewed commit is the one that contains this file (identify it with `git log -1 -- docs/apex/79-wave1-independent-review-package.md`).
- Code: `packages/core/src/demand/` (types, sources, taxonomy, lexicon, supply, planner, verify, index-store, match, results, network, fixtures, proof).
- Tests: `packages/core/test/demand-*.test.ts` (5 files, 221 tests), `packages/db/test/proposed-0060-isolation.test.ts` (3 tests).
- SQL: `packages/db/proposed/0060_demand_index.sql` and `.down.sql`; entry in `packages/db/proposed/README.md`.
- Docs: 75 (Wave 0), 76 (architecture), 77 (results and limits), 78 (Wave 2 plan), this file.
- Not under review and not modified: the protected release candidate `1145784`, any applied migration, any hosted resource.

## 2. How to reproduce (all local; use a throwaway Postgres)
```
pnpm install
pnpm -r typecheck && pnpm exec eslint .
pnpm --filter @wos/core exec vitest run test/demand-*.test.ts            # 221 tests, no database
DATABASE_URL=postgres://app_user:...@127.0.0.1:5432/<scratch> \
DATABASE_URL_OWNER=postgres://wos_owner:...@127.0.0.1:5432/<scratch> \
DATABASE_URL_ADMIN=postgres://postgres@127.0.0.1:5432/<scratch> \
  pnpm --filter @wos/db exec vitest run test/proposed-0060-isolation.test.ts   # scratch DB with migrations applied; rolls back
```
The isolation test applies 0060 inside a transaction and always rolls back; check `schema_migrations` before and after (the test does).

## 3. Claims to refute (each is testable)
1. No code path creates direct demand (tier A or B shown as a request or active commercial opportunity) without verified evidence of the right kind. Try: ingest a business listing or new-business record through any path and see if it can appear under requests; try to promote a record without new evidence.
2. No code path grants permission to contact. Search the code for `grant_communication` callers (there should be none outside tests) and try to reach `canContact` true through ingestion, correction or reinstatement.
3. A suppressed record or organization can never appear in results, including after correction, expiry, reinstatement, retention purge and republication.
4. One tenant can never read, write or affect another's records through the index, the matcher, the results builder or the SQL.
5. A plan can never use a source that is not usable in its mode; AI proposals cannot widen sources, budgets, radius, tiers or mode.
6. Taxpayer identifiers and contact details never enter the index or disclosure views (try SSN-like, W-2/1099, adjusted gross income, routing number, taxpayer id, emails, phone formats, street addresses; try obfuscations the regexes miss, and report them).
7. The synthetic network never reveals sealed contact before requester acceptance of that exact provider, and never after withdrawal or expiry.
8. 0060 applies cleanly on the base schema, adds no extension, alters no existing table, enforces what the application enforces (see the drift test), and rolls back (refusing while suppressions exist).

## 4. Questions I could not answer myself
- Is replacing the 17-state lifecycle with five dimensions plus two flags acceptable, and is not storing "Relevant/Matched" per record the right call?
- Are the tier assignments right, in particular procurement notices as tier B and "public service request from an organization" as tier A?
- Is the generic-word list in `match.ts` complete enough, and is lexical matching an acceptable Wave 1 stopping point?
- Is the suppression key (normalized organization name) adequate, or should it use a stable entity id? Name collisions would over-suppress; spelling variants would under-suppress.
- Does closing a record forcing communication to "not permitted" in SQL (while the TypeScript transition leaves it unchanged but derives `canContact` false) create a divergence that matters?
- 0060 stores `evidence_excerpt` text from third-party sources; is the per-source `allowsExcerpt` flag enforced strongly enough (it is enforced in the application only, not in SQL)?
- The SQL search ranking differs from the in-memory ranking. Is a ranking-parity requirement needed before integration?
- Anything in the synthetic privacy architecture that would not survive legal review (consent scope, coarse location radius of about 7 miles, retention equal to consent expiry).

## 5. What the author already knows is missing
No UI; no integration with existing modules; no database load test; no concurrency tests; no scheduled retention/purge job; lexical matching only; synthetic fixtures authored by the implementer; recall on real wording unmeasured; identity, fraud and dispute design for the network absent. See doc 77 section 8.

## 6. Reviewer acceptance form (to be completed by someone other than the author)
| Item | Reviewer | Result | Evidence |
|---|---|---|---|
| Claims 1-8 attempted | | | |
| Commands in section 2 reproduced | | | |
| Mutation checks reproduced (remove a safeguard, tests must fail) | | | |
| Wave 2 plan (doc 78) reviewed; no live execution authorized by this review | | | |
