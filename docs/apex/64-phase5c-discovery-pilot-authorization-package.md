# 64. Genuine discovery pilot: authorization package (NO DOWNLOAD HAS BEEN MADE; NO COMMUNICATION WILL BE INITIATED)

Status: **awaiting a separate explicit authorization for the download.** This pilot runs locally and does not depend on hosted staging. Details are drawn from the existing repo implementation and doc 54; nothing here was measured on real Overture data, because this session cannot reach the Overture bucket.

## 1. Experiment
Bounded Overture Maps Places extract for **Ascend Auto Glass, metro Atlanta, 50-mile radius**; evaluate the **top 25** candidates only after authorization; relevance is never treated as verified buying intent.

## 2. Exact source
| Item | Value |
|---|---|
| Dataset | Overture Maps Foundation, Places theme |
| Release | `2026-11-18.0` (named in the Overture guide when I read it on 2026-12-06). **You must re-confirm it is still the current release before running; if a newer one exists the profile must be re-pinned** |
| Location | `s3://overturemaps-us-west-2` (public bucket), Overture's documented release layout |
| Bounding box | one box around metro Atlanta, derived from the centre point and 50 statute miles (about 80.5 km); the scan then applies a great-circle distance check (`withinRadius`) so corners of the box outside 50 miles are dropped. Centre coordinates are set in the profile and shown to you before the run |

## 3. Permitted download method
- Tool: DuckDB CLI with the `httpfs` and `spatial` extensions, run on **your** machine, reading the public bucket with anonymous access, via the repo's `extract.ts` (`buildExtractSql`).
- Query shape: single bbox, only the columns needed (no emails, social links or translations), output newline-delimited JSON; operating status is deliberately not pre-filtered.
- Not permitted: scraping any business website, calling any non-Overture provider, any Google/Maps API, any download beyond the one bbox, any retry loop that widens the area.
- This sandbox cannot reach that bucket, so I will not run it. I will give you the exact command from the profile at the moment you authorize.

## 4. Expected volume and resource limits
- **Row count and bytes: unmeasured.** Area scales with the square of the radius: a 50-mile box is about 6.25 times a 20-mile box (50 squared over 20 squared). Treat the download as materially larger than an earlier small-area estimate and let the run report its real size.
- Hard limits I will configure and show before running: max rows written, max output bytes, max wall time, single DuckDB process, local disk only. Exceeding any limit stops the run and reports; it never continues silently.
- Outputs (local files): `report.md`, `top25.csv`, `scan-result.json`, `provenance.json`. No hosted resource, no paid service, no database write.

## 5. Licensing and attribution
Overture Places mixes provider sources. The code admits only records whose licence is CDLA-Permissive-2.0, Apache-2.0 or CC0-1.0 and rejects any other or unknown licence per record (`license_unknown`), so share-alike data cannot enter silently. Attribution written to metadata: "Overture Maps Foundation; provider licences per record". **Open owner items:** confirm the attribution wording the Foundation currently requires; confirm storing public phone numbers and websites is acceptable for your use; a public listing is not permission to contact. This is an engineering review, not legal advice.

## 6. Evaluation rules (after authorization only)
- Rank the top 25 by documented relevance signals (category match, distance, completeness). Each row states which signals fired and which are unknown.
- Every row is labelled "relevance, not verified buying intent". No row is called a lead, a prospect with intent, or a ready contact.
- Real taxonomy labels for automotive categories are unverified until the extract is inspected (`-Inspect`); the first run starts there and I report the labels found before ranking.
- **No communication is initiated** by this pilot: no email, SMS, call, form submission or provider lookup. The importer into Radar needs migrations 0056 to 0059 and is not part of this pilot.

## 7. What I need from you (separately)
1. Authorize the download of release `2026-11-18.0` (or the newer release you name), one Atlanta 50-mile bbox, to your local machine.
2. Confirm the centre point and the limits above.
3. Confirm the attribution and storage items in section 5.
