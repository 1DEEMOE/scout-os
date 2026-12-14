# Owner runbook (Windows): real discovery validation

Status: **development validation mechanism, not the customer experience.** Customers will never download datasets; a reviewed, bounded fetch from an authorized isolated environment is the proposed next step (not built, not authorized). Tags: **[T]** tested here on synthetic data, **[U]** unverified, **[B]** blocked.

What is verified: the pipeline (extract SQL -> validate -> schema check -> scan -> review package) ran end to end here against a local Parquet fixture built in the official Place column shape with DuckDB 2.0.1 [T, M]. What is not: any S3 read, any Windows run of the PowerShell wrapper [U], any real data [B].

## Prerequisites
Windows 10/11; Node 22 LTS (`winget install OpenJS.NodeJS.LTS`); pnpm (`npm i -g pnpm`); DuckDB CLI (`winget install DuckDB.cli`); this repository checked out on branch `apex/wave-0-1`; internet access to Overture's public S3 bucket (and to `labs.overturemaps.org` only if you use `-FetchTaxonomy`). Reopen the terminal after installing.

## Step 1: find the real categories in your territory (no labels needed yet)
```
.\scripts\apex-discovery.ps1 -Profile .\docs\apex\examples\ascend-auto-glass.profile.json -Inspect -Search "auto,car,taxi,truck,rental,dealer,collision,glass"
```
Reads only a bounding box of the 2026-11-18.0 Places release. Writes `apex-runs\<release>_<time>\` containing `places.ndjson`, `extract.sql`, `provenance.json`, `categories.md`. Open `categories.md`: it lists every category present within the radius, with counts and hierarchy paths, plus matches for your keywords.

## Step 2: choose exact labels, review the profile
Edit a copy of the profile: put exact label strings from `categories.md` in `targetCategories` (a parent label matches everything beneath it), set the service radius you actually serve, and put your name in `reviewedBy`. A profile with no reviewer or no labels is refused.

## Step 3: run the scan
```
.\scripts\apex-discovery.ps1 -Profile .\my-profile.json
```
Add `-InputFile <path to places.ndjson>` to reuse a prior extract without downloading again; add `-FetchTaxonomy` to also record the official taxonomy file (release 2026-10-21.0 by default).
Outputs in the run folder: `report.md` (top 25 for review, funnel, source coverage, rejected sample), `top25.csv` (with blank `owner_relevant` and `owner_note` columns for you), `scan-result.json`, `provenance.json` (release, SQL hash, file size and SHA-256, licence table used, DuckDB version, durations).

## Expected result and exit codes
`0` succeeded, `2` partial, `1` failed or prerequisite missing. A failed scan lists no businesses: failure is never shown as an empty list.

## Resource estimates (all **unmeasured** [A]; provenance.json records actuals)
Download: DuckDB reads only the row groups whose bbox statistics overlap your box, so far less than the whole Places theme, but I could not measure it; expect minutes on a home connection for a metro box. Output file: tens of MB for a metro area [A]. Memory: the scan holds the territory's rows in memory (cap 5,000,000 rows). Disk: output file size plus the DuckDB extension cache. Cost: no paid service is used.

## Failure handling
| Symptom | Meaning | Action |
|---|---|---|
| "DuckDB CLI not found" | prerequisite | install, reopen terminal |
| extraction error naming a column | release schema differs from what the SQL expects | stop; report the message; do not edit the SQL blindly |
| "extract is empty" | wrong release or territory, or interrupted transfer | re-run; check the release id |
| "source schema incompatible" | rows lack `basic_category`/`taxonomy` or use removed `categories` | use a current release |
| "none of the target categories exist" | labels not in this data | pick labels from `categories.md` |
| "dataset not in the licence table" | a provider name this tool does not know | do not proceed; report the dataset names listed |

## After the run: you measure quality
Fill `owner_relevant` (yes/no) in `top25.csv` for each row. Relevant divided by 25 is the Wave 1 relevance result (target 80%); count obvious duplicates (target under 5%). The report already computes geographic relevance and provenance completeness from its own output; it cannot measure relevance.
