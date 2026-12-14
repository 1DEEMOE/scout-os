# Ascend Auto Glass pilot: owner runbook (Windows), pinned

**Pinned code commit: `b8146f7`** on branch `apex/wave-0-1`. The branch has not been pushed. You receive the exact source as one file, `nodwright-apex-b8146f7.bundle`, so you never need to clone an unpublished commit from the internet.

Nothing in this runbook sends anything to anyone, reads any Nodwright database, or stores a credential. It downloads public Overture data (about to be your decision; see "Before you start").

## Before you start
You approve one download of public map data from Overture Maps (release 2026-11-18.0, one bounding box around Atlanta). It is read-only public data; size is unmeasured, expect minutes on a home connection. If you do not approve it, stop here.

## One-time setup (about 15 minutes)
1. Open PowerShell and run: `winget install OpenJS.NodeJS.LTS` then `winget install DuckDB.cli` then close and reopen PowerShell, then `npm install -g pnpm`.
2. Put `nodwright-apex-b8146f7.bundle` in your Downloads folder, then run:
   ```
   cd $HOME
   git clone $HOME\Downloads\nodwright-apex-b8146f7.bundle nodwright
   cd nodwright
   git checkout b8146f7
   git log -1 --format=%H     # must print the full hash that starts with b8146f7
   ```
   If the hash does not start with `b8146f7`, stop and tell me.

## Run (two commands)
```
.\scripts\apex-discovery.ps1 -Profile .\docs\apex\examples\ascend-auto-glass.profile.json -Inspect -Search "auto,car,taxi,truck,rental,dealer,collision,glass"
```
Open `apex-runs\<release>_<time>\categories.md`. It lists the real category names in your area. Copy the profile to `my-profile.json`, put the exact names you want in `targetCategories`, keep the radius you actually serve, then:
```
.\scripts\apex-discovery.ps1 -Profile .\my-profile.json
```
Output folder contains `report.md` (top 25), `top25.csv`, `scan-result.json`, `provenance.json`. Exit codes: 0 succeeded, 2 partial, 1 failed.

## Then in the app (needs the Radar import screen)
Import `scan-result.json` and `provenance.json` on the Radar page, review the opportunities, mark each relevant or not (`owner_relevant` column in `top25.csv` is for your notes), and send me the CSV and `provenance.json`. Do not send anything to any business.

## What this will and will not show
It can show 25 real, located businesses with source and release. It cannot show that any of them needs glass work or wants to buy; the report says so. Research (reading each business's website) is a separate step needing separately authorized network access.
Targets to be measured from your review: at least 80% relevance in the top 25, 90% geographic relevance, under 5% duplicates, zero fabricated businesses. If fewer than 25 qualify the report lists the actual number.

## If something fails
See the table in docs/apex/04-wave1-runbook.md. Do not edit the SQL; send me the message.
