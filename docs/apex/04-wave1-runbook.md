# Wave 1a runbook: run a real discovery scan on your own machine

Status: code and tests exist [T on synthetic data, M]. **No real scan has been run by me** [B]: this workspace cannot reach Overture's storage. Nothing here touches a database, sends anything, or deploys.

## 1. Get an extract (you do this; it is a download, so it needs your decision)
Overture Places release `2026-11-18.0` is the release named on the Overture guide I read (retrieved 2026-12-05). Using DuckDB on your machine, from the pattern that guide shows (I did not run it) [U]:
```sql
INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2';
COPY (
  SELECT id, names, confidence, operating_status, taxonomy, basic_category, addresses, phones, websites, sources,
         ST_AsGeoJSON(geometry)::JSON AS geometry
  FROM read_parquet('s3://overturemaps-us-west-2/release/2026-11-18.0/theme=places/type=place/*')
  WHERE bbox.xmin BETWEEN -84.60 AND -84.17 AND bbox.ymin BETWEEN 33.60 AND 33.90
) TO 'places.ndjson' (FORMAT json);
```
Adjust the box to your territory (needs the `spatial` extension for ST_AsGeoJSON; `emails` and `socials` are deliberately not exported). Check the output has one JSON object per line.

## 2. Edit a profile
Copy `docs/apex/examples/profile.example.json`. `targetLabelTokens` are fragments of Overture category labels, matched as substrings. I have **not** verified which labels exist for your target customers: the taxonomy page I read lists only a few (e.g. `gas_station`, `restaurant`). Browse the Taxonomy Explorer, pick real labels, and look at the `noCategoryMatch` counter after a scan. A profile must name a reviewer or it is refused.

## 3. Run
`npx tsx packages/core/scripts/discovery-scan.ts --profile profile.json --input places.ndjson --release 2026-11-18.0 --out report.json`
Reads: only your two files. Writes: only `--out`. Exit 0 succeeded, 2 partial, 1 failed.

## 4. Measure quality yourself (gate A6)
Open `report.json`, read the first 25 candidates, and count how many are businesses you would really want to approach. That ratio, not any number I state, is the Wave 1 quality result. Also count obvious duplicates.

## What this does not do
Does not verify phone numbers or email, does not find buying intent, does not store anything, and is not connected to the Nodwright database or UI yet (Wave 1b needs a reviewed migration).
