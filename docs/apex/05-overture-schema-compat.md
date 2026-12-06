# Overture Places schema compatibility findings

Date: 2026-12-06. Method: read the official schema source (clone of `OvertureMaps/schema` at commit `4a2b2f0`, dated 2026-12-03) and the official docs pages. Tags: **[V-doc]** read in official source or docs (not independently confirmed against live data), **[B]** blocked, **[U]** unverified.

## What I found
| # | Finding | Evidence | Effect on code |
|---|---|---|---|
| 1 | `categories` was removed from Places as of the **September 2026** release; replaced by `basic_category` and `taxonomy`. | Places guide [V-doc] | Old normalizer read only `categories`-style data; it would have returned nothing on current data. Fixed: reads v2; legacy detected and reported. |
| 2 | The official schema source names the alternates field `taxonomy.alternates` (plural); the docs taxonomy page spells it `alternate`. | schema `place.py` vs docs page [V-doc] | Both accepted. |
| 3 | `taxonomy.primary` must equal the last `hierarchy` entry; `hierarchy` runs general to specific. | schema `place.py` [V-doc] | Hierarchy matching: a parent label matches everything beneath it. |
| 4 | `operating_status` is `open`, `permanently_closed`, `temporarily_closed`, or null; a permanently closed place has confidence 0. A 2026-05-20 release note says some providers' status became null instead of open. | schema; release notes [V-doc] | Null means unknown, not closed. Both closed states are excluded. |
| 5 | `confidence` is "how confident we are that the place exists", 0 to 1, null = no estimate. | schema [V-doc] | Stored as `sourceConfidence` only. Never used for fit, intent, contact accuracy or Hot status. |
| 6 | `sources[].license` is optional (SPDX when available); the Places guide gives licences per provider (CDLA-Permissive-2.0 for Meta, Microsoft, PinMeTo, Krick, RenderSEO, DAC, BrightQuery, Birdeye, Uberall, OpenTravel Alliance; Apache-2.0 Foursquare; CC0-1.0 AllThePlaces); there is no theme-wide licence statement. | schema; guide; attribution page [V-doc] | **My Wave 1a code decided licences from a dataset-name list I had invented. Replaced** by this documented table. The exact dataset strings inside real records are **[U]**; unknown ones are dropped, counted and listed, and a majority of unknowns fails the scan. |
| 7 | The official examples use a GeoJSON `Feature` with a `properties` wrapper and region codes like `US-TX`; DuckDB exports are flat. | schema examples [V-doc] | Both shapes accepted. |
| 8 | Schema version selector shows v2.0.0 (current) and v1.18.0; data release `2026-11-18.0` is the latest the guide names. | docs [V-doc] | Release is a required, recorded input. |
| 9 | The docs describe `categories` as "removed", while a tip on the same page says it stays "for several months". The 2026-05-20 note said removal in June 2026; the guide says September. | docs pages [V-doc] | Treated as removed; legacy rows only accepted with an explicit flag, and the scan fails if most rows are legacy. |
| 10 | The official taxonomy CSVs are listed at `labs.overturemaps.org/.../2026-10-21.0/taxonomy.csv` (also `basic_categories.csv` and `taxonomy_to_legacy_categories.csv`). That is **a different release (2026-10-21.0) from the data release (2026-11-18.0)**. | Taxonomy Explorer page [V-doc] | Registry records a taxonomy release and warns on mismatch. |

## Not obtained
- **The taxonomy CSV itself [B]**: the host is not on this session's fetch allowlist, and a search did not surface it. I did not work around the refusal. The CSV's real header is unseen, so the parser accepts only recognisable headers and refuses anything else (tests use an assumed format, labelled).
- **Which labels exist for automotive categories [B]**. Not guessed. The workflow's `-Inspect` mode reads them from the real extract.
- **Real dataset strings in `sources[].dataset` [U]**.

## What the code now does
Version-aware: current taxonomy; exact, hierarchical and alternate matching; observed-label registry plus optional official CSV; deprecated-label redirects (when the CSV provides them); taxonomy/data release mismatch warning; scan **fails** (never "empty success") on legacy or category-less data, on target labels that exist nowhere in the extract, and on majority-unlicensable rows. 38 tests; nine rule mutants caught.
