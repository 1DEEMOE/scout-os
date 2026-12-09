# 73. Wave 0: source verification addendum (2026-12-09)

Extends doc 01 (Overture, Foursquare, OSM, SAM.gov, Georgia SOS, municipal portals, first-party) with the sources named in the new directive. Method: one standard web search per source, reading search excerpts of official or data.gov catalog pages only. **No source is approved for collection or storage.** Full terms were not read; "license" below is what the catalog entry states.

| Source | Verified from official/catalog page | Not verified | Key limits for Nodwright |
|---|---|---|---|
| FMCSA Company Census File (data.transportation.gov `az4n-8mr2`) | Public; active, inactive and pending entities; updated daily from a 24-hour-old database; CSV/JSON/XML downloads; excludes shipper-only and HMSP-permit entities | Catalog license field reads "unknown-license"; field list not read | Contains street addresses; the dataset's keywords mention drivers, so treat any person-name field as prohibited. Existence of a carrier is not need for glass. |
| SBA 7(a)/504 FOIA (data.sba.gov) | Quarterly CSVs, "as of June 30, 2026"; license stated "U.S. Government Works" / public domain; borrower name, address, ZIP, NAICS present | Exact column list (dictionary is an xlsx, not read) | Borrowers include sole proprietors and individuals: the organization-only filter is mandatory. Loan approval is history, not buying intent; quarterly lag. |
| NWS API (api.weather.gov) | No key; descriptive User-Agent required; unpublished rate limit, retry after limit clears; documentation says data is open for any purpose | Alert-field specifics | Current alerts only; never evidence about a specific property. |
| NCEI Storm Events | Data from NWS, updated about 75-90 days after month end; thunderstorm wind and hail digitized from 1955-1992 paper; full event types from 1996; bulk CSV download | Hail record counts for Atlanta-area counties (to be computed, doc requires "do not hard-code December") | Historical seasonality is aggregate context; the 75-90 day lag means it is not a current-event feed. |
| NOAA SPC storm reports | Not re-verified this wave (used by existing storms adapter, doc 01 S7) | Everything | Same as above |
| IRS SOI ZIP data | Tax Years 1998, 2001 and 2004-2022 listed on the hub; a separate page for Tax Year 2023 exists, so the hub text is out of date; "number of returns approximates households"; disclosure-protection procedures exist; users guide in DOCX | Which field is business income vs Schedule C; paid-preparer field existence | Aggregate only. Do not label any variable "Schedule C filers" until the record layout confirms it. |
| Census APIs (CBP/ZBP) | Terms page requires a notice that the product uses the Census API but is not endorsed; CBP latest year 2023; ZBP folded into CBP from 2019; the user guide says a key is required for all queries (another page says 500 queries per IP per day without) | Which statement is current | Treat a free key as required: that is an owner signup decision (D5). Aggregates only. |
| Census Geocoder, ZCTA, Building Permits Survey | Not verified this wave | All | Mark "unverified" in any source plan |
| Overture, OSM, Foursquare, SAM.gov, GA SOS | Covered in doc 01 (2026-12-06), excerpts only | Full license texts | Unchanged: Overture licensing and ODbL share-alike need owner review (D6). |
| Official municipal and procurement sources | Not enumerated | All | Needs per-portal review for the Roswell/30075 pilot. |

## Findings that change design
1. SBA FOIA is the only newly verified free source that lists business names with addresses and NAICS, but it carries individuals; without the person filter it would violate the organization-only rule.
2. NCEI's lag and the aggregate nature of hail data confirm the brief: storms are context, never per-business need.
3. Source "independence": SBA and Census link internally (an NSF page shows SBA data linked to the Census business register), so appearing in both is not independent corroboration.
