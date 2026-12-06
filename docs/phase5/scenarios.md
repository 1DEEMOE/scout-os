# End-to-end scenarios (S26) — evidence is executed tests on disposable PG16, synthetic data

| Scenario | Evidence | Result |
|---|---|---|
| A genuine quote request | `p5-pipeline-e2e` A | verified provider-timed inbound → attributed → identity verified → evaluation recorded; Hot only when all gates hold; recommendation uses live suppression |
| B public-only | `intelligence-evaluate` + benchmark E1 | **engine level only** — never Hot, intent ≤ 45, no consent implied. The DB snapshot has no public-record intake yet [U] |
| C STOP | `p5-pipeline-e2e` C | suppression recorded, evaluation unchanged in class but channel blocked; recommendation `do_not_contact` when none authorized |
| D ambiguous identity | `p5-pipeline-e2e` D | no match decision ⇒ not Hot, confidence not high, queued for staff review |
| E historical replay | `p5-pipeline-e2e` E (two cases) | event predating key validity is refused (not attributed); old-key reconciliation never counts as fresh intent |
Screenshots: **not produced** (no hosted/running app session; pages typecheck and are exercised at service level). [U]
