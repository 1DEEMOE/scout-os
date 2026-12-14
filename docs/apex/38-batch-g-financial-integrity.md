# Batch G (part 1): fixture isolation, financial semantics and reporting closure

Checkpoint base `83aef7b`. Branch `apex/design-transform`. Nothing here is pushed, deployed or migrated.

## 1. Fixture isolation (G6, first priority)

**Problem.** The outcome and Autopilot audit tables are append-only. Fixtures write tagged synthetic rows there, and removing them needed the database
administrator with triggers bypassed. The earlier guard was a regex on the database name only.

**Evaluation of elimination.**

| Option | Verdict |
|---|---|
| Erase fixture-owned entities and let the cascade remove outcome events (the trigger already allows cascade deletes) | Possible for outcome events only. Autopilot audit rows reference entities with `ON DELETE SET NULL`, which the append-only guard does not allow, and the fixtures deliberately reuse the seeded businesses so the Batch F evidence stays comparable. Not adopted now. |
| Destroy and recreate a database per run | The right answer for CI and the recommended direction: no bypass at all. It needs a per-run database provisioned before the app starts, which changes the test harness; proposed, not built. |
| Dedicated credentials | The bypass requires a superuser regardless (`session_replication_role` is superuser-only); a separate role does not remove the need. |
| Keep the bypass, make it fail closed | Adopted. |

**Safeguards now in place** (`apps/web/e2e/disposable-guard.ts`, used by both fixtures; independent of each other):

1. Target URL is loopback or a unix socket, and the database name is exactly `wos_e2e` (remote hosts, `wos_test`, `wos_e2e_prod`, `postgres`, no name all refuse).
2. The database must carry a marker (database COMMENT) equal to a secret in a local, git-ignored file. Both are written only by `markDatabaseDisposable`, which itself refuses
   unless every user in the database is on the reserved `.test` domain (a missing users table also refuses).
3. The same identity check (name, marker, server address) is repeated **inside the cleanup transaction** on the live server. If it fails, the script raises and nothing runs.
4. Only rows with the fixture tags, in an explicit list of workspace ids, are removed. A row cap applies. Untagged rows are counted before and after; any difference raises and rolls back.
5. The bypass is `SET LOCAL session_replication_role = replica`. It ends with the transaction (commit, rollback, or a killed connection). Triggers are never disabled with `ALTER TABLE`, so interruption cannot leave protection off.
6. Application code cannot reach it: no source under `apps/web/src`, `packages/core/src` or `packages/db/src` references the guard or the bypass (tested); application roles cannot change `session_replication_role` and cannot delete (tested).

**Negative tests** (`apps/web/test/fixture-guard.test.ts`, 26 tests; database tests use throwaway databases created and dropped by the test): remote, cloud, private-network, production-like, CI, look-alike and default
database names; non-PostgreSQL URLs; missing marker file; empty or injected tenant list; injected table name; unmarked database; wrong marker; real-looking user present; no users table; row-cap exceeded;
failure after the bypass (rows restored, trigger still enabled, new session in normal mode, plain delete still refused); tagged-but-other-actor rows and other workspaces untouched; application roles denied.

**Exact remaining risk.** Someone with local superuser access who (a) reaches a real database through a loopback tunnel, (b) that database is named `wos_e2e`, and (c) every user in it is on `.test`, could mark and clean it. That
combination is not a realistic accident, and even then only fixture-tagged rows of listed workspaces are removable. A per-run database (above) removes this class entirely. The guard is a test-harness control, not a production control; production has no such path.

## 2. Financial event semantics (what the architecture can and cannot establish)

Verified in the write paths (`appendManualOutcome`, `correctOutcomeEvent`, `recordOutcome`):

* No write path supplies `occurred_at`. The column default `now()` assigns it, so **the business date and the recording date are the same value by construction.**
* Users cannot enter a historical date. There is no outcome import that carries historical timestamps. Delayed ingestion is therefore recorded at the time it is ingested.
* Corrections and refunds are recorded at the time they are entered; they carry no independent business date. A correction does not carry the date of the entry it voids, but it points at it (`corrects_event_id`).
* Future-dated rows cannot be produced through the application (only by direct database writes, such as fixtures); the report ignores and counts them.

**Consequence.** A payment received on Nov 28 and recorded on Dec 2 appears in December. Reports state this plainly. **Material limitation, additive proposal (not applied):** add a nullable `effective_on date` to
`discovery_outcome_events` (filled only for owner-entered historical dates, validated not in the future, with the recorded `occurred_at` kept as the immutable record time), let periods group by `COALESCE(effective_on, occurred_at::date in the workspace zone)`,
and show both dates on the entry. Needs owner approval and a migration; tested first in a disposable database. No second timestamp has been invented in the meantime.

## 3. Reporting policy (restated history)

Unchanged and now stated on the page: figures are operational, not accounting statements; each payment or refund belongs to the day it was recorded; marking a payment as a mistake removes it from the period it was recorded in, so a past period can change; corrections are counted separately in the period they were recorded; refunds count when recorded even if the sale was earlier.

## 4. Boundary and comparison verification

`packages/core/test/period-report.test.ts` (40 tests, expectations worked out by hand in comments): leap and non-leap February, 30 and 31 day months, quarter-end and year-end instants (and the zone deciding midnight),
DST spring-forward (23 h) and fall-back (25 h), workspace time-zone change (a boundary event moves months, all-history does not change), missing and invalid zone fallback to UTC (stated on the page),
multiple corrections (a correction of a correction restores the original), partial refunds, a refund after a corrected payment, future-dated corrections (ignored and counted), late-recorded outcomes, empty periods,
1,000 payments of the maximum $10,000,000 (exact), and a total beyond the safe-integer range (refused rather than shown wrong).

**Defect found and fixed during this review:** the comparison for "this month" on e.g. March 30 ran 30 days from Feb 1 and spilled into March; quarter and year-to-date had the same overshoot at quarter lengths and leap years. Comparisons are now capped at the whole earlier period and labelled
("all of last month (28 days, fewer than the 30 days counted so far, so the two are not the same length)"). **Method (displayed on the page):** calendar days in the workspace time zone, not elapsed hours; today counts as a whole day.
A percentage is shown only when the earlier figure is positive and the current one is not negative.

## 5. Metric registry and consistency

`packages/core/src/discovery/metric-registry.ts` defines each figure (name, definition, source, calculation, period, attribution, currency, cost coverage, permissions, limitations, and the exact label each surface uses). `test/metric-registry.test.ts` checks completeness,
that no entry overclaims, that each surface file still contains its registered label, and that the lifetime net equals the all-history period net. Results shows the period definitions from the registry. Command Center "Collected, net of refunds", Results "Net collected, as recorded" and the all-history period are one number
(end-to-end test on the deterministic fixture, $9,881,516.71). Finance (billing-system invoices) and provider spend are documented as different sources that are never reconciled with recorded revenue.

**Vocabulary (resolved in G3):** both Results blocks now say "No Nodwright link recorded" (it states what the data shows rather than asserting the money is unrelated). The one assertion that used the old wording (`results.spec.ts`) was updated deliberately, not weakened: it still requires the label to be visible.

## 6. Charting decision

The accessible table-with-bars is retained. It shows only periods with recorded money, draws negatives distinctly with sign, and states that a missing row is not a measured zero. No charting dependency was added. A true time-series chart is not justified by the data volume a typical workspace has today.

## 7. Closure evidence (checkpoint d2966e7 onward)

### 7.1 Fixture isolation, requirement by requirement
| Requirement | Evidence (`apps/web/test/fixture-guard.test.ts`, 29 tests) |
|---|---|
| Disposable database identity | target checks accept only a loopback host and an exact allowed name; remote, cloud, private-network, production-like, CI, look-alike and default databases are refused (10 refusals) |
| Dedicated test authorization | "needs the local marker file"; "fails closed on a database never marked disposable"; "…carries a different marker than this computer" |
| Reserved synthetic email | "refuses to mark a database that holds a real-looking user, and writes nothing"; `.test` alone is never sufficient (the marker, host and name are all required as well) |
| Misconfigured environments | explicit tenant list of real ids required; table names must be plain identifiers; the script never disables a trigger |
| Missing-table behavior | "refuses to mark a database with no users table (it cannot be confirmed)" |
| Persistent database protection | production-like names refused before connecting; no application source references the guard, the bypass or the e2e folder (static test); application database roles cannot use the bypass |
| Tagged-record isolation | "removes only tagged rows of the listed workspace"; row cap refuses and changes nothing; an untagged-row change inside the transaction is detected and rolled back |
| Append-only protection restoration | the bypass is transaction-local; a failure after the bypass rolls back and protection stays on |
| Failure and interruption | failure rollback test, plus NEW: a connection killed mid-transaction (`pg_terminate_backend`) leaves all 5 rows and a plain delete is still blocked afterwards |
| Benchmark seeders use equivalent rules | NEW: benchmark databases are accepted only under their own name pattern on a loopback host (and refused by the fixture default); every benchmark script is checked for the name pattern and the benchmark marker. This found one script (`profile-engine.ts`) that read the marker without checking it; fixed |
Residual risk, unchanged: a loopback tunnel to a database named `wos_e2e` whose users are all `.test`. A per-run database removes it. No destructive behavior was tested against any persistent database; the tests create and drop their own databases.

### 7.2 Cross-surface reconciliation
| Surface | Figure | Same as | Different from, and why |
|---|---|---|---|
| Command Center | Collected, net of refunds | Results "Net collected, as recorded" and the all-history period (one number; end-to-end test, $9,881,516.71) | Not invoices, not provider spend |
| Results (all history and periods) | Payments collected, refunds recorded, net recorded | Command Center (all history); a period figure is a different window, labelled | Restated history: a correction leaves its original period and is counted where recorded |
| Autopilot | Spent today (provider charges and reservations) | Results "Business research" cost is the measured research part of the same ledger | Not total acquisition cost; not AI usage; not revenue |
| Finance | Overdue invoices | none | A billing-system source; never reconciled with recorded revenue |
| Billing | Monthly AI budget and AI spend (NEW registry entry `ai_usage_spend`) | none | Separate meter from provider spend; never added to it |
| Radar record | Individual owner-entered entries | Sums into the same event stream as Results | Entry-level, not a total |
The registry test checks that each registered label still appears in its surface file.

### 7.3 `occurred_at` write-path findings
Unchanged and re-checked: no application write path supplies `occurred_at`; the database default `now()` assigns it, so the business date and the recording date are the same value by construction. Nothing in this document describes them as independently verified. An additive `effective_on` column remains a proposal only (section 2).
