# 54. Phase 5 discovery readiness audit, bounded pilot plan, licensing, economics, staging prerequisites

**Nothing in this document was executed against real data. No external acquisition, no persistent migration, no paid resource, no communication.**
Code state audited: commit `32e5237` (Phase 5 working branch, after Phase 4 candidate `dd0c376`).

## 1. Readiness audit of the existing Overture implementation (read from the repo)
| Area | What exists (file) | Verdict |
|---|---|---|
| Version-aware taxonomy | `taxonomy.ts`: current `taxonomy.primary/hierarchy/alternates`, legacy `categories` accepted, observed-label registry, optional official CSV, release-mismatch warning, hierarchical matching | Built; the official CSV was never obtained in this environment, so real automotive labels are unverified until `-Inspect` runs on a real extract |
| Extraction | `extract.ts` `buildExtractSql`: one bounding box, only needed columns (no emails, social, translations), newline-delimited JSON; operating status deliberately not pre-filtered | Built; needs DuckDB CLI and network to `s3://overturemaps-us-west-2` (not reachable from this session) |
| Provider attribution and licences | `places.ts` `PROVIDER_LICENSES` (CDLA-Permissive-2.0, Apache-2.0, CC0-1.0); a record with an unknown or share-alike licence is rejected as `license_unknown` | Built; licence table was read from the Overture guide on 2026-12-06; exact dataset strings inside real records are **unverified** |
| Geographic filtering | bbox in extract plus great-circle distance check in the scan (`withinRadius`) | Built; fixture run: 0 out-of-area when all rows are inside |
| Category mapping | strategy engine → exact labels only from a taxonomy; custom strategies need labels added through `reviewStrategy` | Built and tested; proven again by `universal-strategy.test.ts` |
| Deduplication | resolver/dedupe in the scan (`duplicates` counter) | Built; **this Phase 5 fixture run did not exercise it** (counter 0; both copies may have been dropped earlier by the confidence filter), so duplicate behaviour is not re-verified here |
| Operating status | `permanently_closed`/temporarily closed rejected and counted; null kept as "status unknown" | Built; fixture: 6 closed rejected |
| Source provenance | `provenance.json`: tool, release, profile hash, plan, licence table and its source, input hash and bytes, counters, timings | Built |
| Confidence interpretation | stored as existence confidence only; never used for fit, intent or contact accuracy | Built; report states "Nothing here is a buying signal" |
| Import compatibility | `import.ts` validates `scan-result.json` + `provenance.json` (licence enum, release regex, source id) | Built; Radar import needs the discovery tables (migrations 0056 to 0059) |
| Research integration | `research*.ts`: built, not connected to live pages | Not operational |
| Cost controls | `cost.ts`, `budget.ts`; research capped (design assumption 100 per month) | Built; figures are hypotheses |

**Executable locally without persistent staging migrations:** the whole extract → validate → scan → review-package path (`packages/core/scripts/discovery-run.ts`, Windows wrapper `scripts/apex-discovery.ps1`). It reads no Nodwright database and writes only to its output folder. Verified at this commit on a **synthetic** fixture (`--input`): `scan SUCCEEDED: 32 candidates from 61 rows`, 6 closed, 15 below confidence, 8 no category match, 0 malformed, 100% provenance completeness, runtime under 1 s. That proves the plumbing, not the quality of any real data.
**Not executable without a migration:** importing results into the Radar page (needs discovery tables).

## 2. Bounded pilot plan: Ascend Auto Glass, metro Atlanta (proposal; owner confirms every item)
- **Geography:** center 33.749, -84.388 (downtown Atlanta), **50 miles proposed** (the earlier draft used 20; owner decides). Profile: `examples/ascend-auto-glass-metro-atlanta-50mi.profile.json`.
- **Source and release:** Overture Maps Places release `2026-11-18.0` (the latest named in the guide when read), one bounding box only. The release must be re-checked by the owner before running.
- **Categories (potential relevance, not verified buyers):** dealerships, fleet operators, rental, automotive repair, collision, commercial vehicle operators, automotive service partners. Exact labels are chosen from the real extract with `-Inspect` (never guessed).
- **Exact commands (owner's Windows machine, after the owner approves one public-data download):**
  `./scripts/apex-discovery.ps1 -Profile ./docs/apex/examples/ascend-auto-glass-metro-atlanta-50mi.profile.json -Inspect -Search "auto,car,taxi,truck,rental,dealer,collision,glass"` then fill `targetCategories` and run `./scripts/apex-discovery.ps1 -Profile ./my-profile.json`.
  Re-pin the code bundle to the owner-approved commit first. The Phase 4 runbook `51-ascend-auto-glass-pilot-and-discovery-runbook.md` already describes a 50-mile Atlanta area and remains the step-by-step guide; the older `21-ascend-pilot-runbook.md` (20 miles, pinned to `b8146f7`) is **stale**.
- **Expected resource use:** download size and time are **unmeasured** (area grows with the square of the radius, so a 50-mile box covers about 6 times the area of a 20-mile box (50 squared over 20 squared is 6.25), so expect a materially larger download than the earlier estimate); output is four files (report.md, top25.csv, scan-result.json, provenance.json). No hosted resource, no paid service.
- **Stop conditions:** unclear source terms; any result described as a verified buyer; any step that would contact someone.

## 3. Proposed acceptance criteria (targets, not achieved results)
At least 80% relevant in the top 25; at least 90% geographically accurate; under 5% duplicates; complete provenance for accepted records; zero fabricated businesses; zero unsupported buying-intent claims; zero unauthorized communication. Evaluated by the owner on the highest-ranked 25 using `top25.csv` (`owner_relevant` column). The tool computes geographic relevance, provenance completeness and duplicate pairs; **owner relevance is "PENDING OWNER REVIEW"** by design. Also to record: business existence (spot-check by hand), operating status, contact-information availability, research feasibility, strategy usefulness.

## 4. Source licensing and provenance review
Overture Places mixes providers; the current table permits only CDLA-Permissive-2.0, Apache-2.0 and CC0-1.0 and rejects the rest per record, so share-alike data cannot enter silently. Attribution string written to import metadata: "Overture Maps Foundation; provider licences per record". Open items for the owner: confirm the attribution wording the Foundation requires; confirm that storing public phone numbers and websites is acceptable for the intended use; a public listing is not permission to contact (code states this and blocks outbound). This is an engineering review, not legal advice.

## 5. Discovery economics measurement plan (nothing measured yet)
Record per run from `provenance.json` and the owner's stopwatch: download bytes and seconds (extract), scan seconds, rows read, rejected by reason, emitted; then derive cost per scan (compute is the owner's machine, so $0 marginal; state that), cost per discovered business, cost per relevant business (after owner review), cost per researched business (research not connected: not measurable), research success rate (n/a), cache effectiveness (n/a). Hypothetical figures in strategies ($1 to $5 per month for 100 researched) are labelled "hypothesis" and must not be quoted as measured.

## 6. Hosted staging prerequisites (acceptance plan; none applied)
1. Exact candidate commit named and independently reviewed (not yet). 2. Database identity: confirm the staging database name and host, and that it is not production, before any change. 3. Existing migration state recorded (the applied-migrations table, copied into the review record), proposed 0056 to 0059 reviewed for ordering. 4. Required roles (`app_user`, owner role) and RLS policies on the four discovery tables verified. 5. Backup taken and a rollback script tested against a copy. 6. Environment configuration reviewed: no live communication key, test provider only. 7. Worker capability restrictions: the worker stays off until the owner enables it (a running web app is not authorization for a worker). 8. Tenant-isolation test suite run against staging. 9. External communication default-off verified. **Migrations 0056 to 0059 are not applied and will not be until the owner authorizes the reviewed plan.**
