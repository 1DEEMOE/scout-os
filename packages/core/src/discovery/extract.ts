import type { DiscoveryPlan } from "./plan";

export const RELEASE_ID = /^\d{4}-\d{2}-\d{2}\.\d+$/;
export const overtureSource = (release: string): string => `s3://overturemaps-us-west-2/release/${release}/theme=places/type=place/*`;
/** Taxonomy CSV location printed on the official Taxonomy Explorer page (retrieved 2026-12-05). Its release can differ from the data release. */
export const taxonomyCsvUrl = (taxonomyRelease: string): string => `https://labs.overturemaps.org/web-tools/taxonomy-explorer/taxonomy/${taxonomyRelease}/taxonomy.csv`;

const lit = (s: string): string => `'${s.replace(/'/g, "''")}'`;
export type ExtractSql = { ok: true; sql: string } | { ok: false; error: string };

/**
 * DuckDB SQL that reads ONLY the territory's bounding box and ONLY the columns discovery needs (no emails, no social handles, no name translations),
 * writing newline-delimited JSON. A point's bbox is the point, so lon/lat come from bbox without needing the spatial extension.
 * Operating status is deliberately not pre-filtered so the scan can report what it rejected.
 */
export function buildExtractSql(plan: DiscoveryPlan, release: string, outFile: string, source?: string): ExtractSql {
  if (!RELEASE_ID.test(release)) return { ok: false, error: "release must look like 2026-11-18.0" };
  const src = source ?? overtureSource(release);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(src) || /[\u0000-\u001f]/.test(outFile)) return { ok: false, error: "paths must not contain control characters" };
  const remote = /^(s3|https?):\/\//i.test(src);
  const b = plan.bbox;
  const sql = [
    `-- Nodwright discovery extract. Release ${release}. Territory bbox only.`,
    ...(remote ? ["INSTALL httpfs;", "LOAD httpfs;", "SET s3_region='us-west-2';"] : []),
    "COPY (",
    "  SELECT id, {'primary': names.primary} AS names, confidence, operating_status, basic_category, taxonomy,",
    "         addresses, phones, websites, sources, bbox.xmin AS lon, bbox.ymin AS lat",
    `  FROM read_parquet(${lit(src)}, hive_partitioning=1)`,
    `  WHERE bbox.xmin BETWEEN ${b.xmin.toFixed(6)} AND ${b.xmax.toFixed(6)}`,
    `    AND bbox.ymin BETWEEN ${b.ymin.toFixed(6)} AND ${b.ymax.toFixed(6)}`,
    `) TO ${lit(outFile)} (FORMAT json);`,
    "",
  ].join("\n");
  return { ok: true, sql };
}
