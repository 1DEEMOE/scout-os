# Controlled pilot release plan (nothing deployed)

Each gate is separate. Passing one authorizes nothing else.

| # | Gate | Required evidence | Current blockers | Responsible | Needs explicit authorization |
|---|---|---|---|---|---|
| 1 | Local engineering acceptance | exact-commit full Vitest, Playwright, lint, typecheck, migration + role + isolation tests, mutation report, clean tree | see final report for current status | engineering | no |
| 2 | Independent security acceptance | reviewer reproduces 20-independent-review-package.md steps; written findings; all critical/high closed | no independent reviewer engaged; self-review only | owner appoints reviewer | yes: choosing reviewer; closing findings |
| 3 | Genuine discovery validation | owner-run Ascend pilot: 25 opportunities, owner relevance >=80%, geo >=90%, duplicates <5%, provenance complete, zero fabricated or unauthorized | needs real Overture extract (sandbox cannot fetch); owner runs it | owner | yes: running real extraction and reviewing results |
| 4 | Isolated staging acceptance | proposed migrations 0056-0059 applied to a NEW isolated staging DB; staging gate on; worker boundary on; synthetic data only; staging-owner-checklist all green | staging DBs are empty and unprovisioned; migrations unapplied | owner (provisioning), engineering | yes: applying migrations, any paid resource |
| 5 | Controlled customer pilot | named pilot customers, written terms, support path, rollback rehearsed, hosted scheduler decision made (docs/apex/15) | scheduler unbuilt; no pilot customer; no pricing | owner | yes |
| 6 | Communication-provider activation | separate policy review (17-communication-policy-readiness.md) approved; provider chosen; consent/suppression ledger authoritative; per-send approval retained; legal review | everything; live sending does not exist | owner + counsel | yes: provider, policy, activation |
| 7 | Commercial production release | gates 1-6 closed; pricing set from measured costs; support, monitoring, backups, incident process | gates 1-6 | owner | yes |
