import { createHash } from "node:crypto";
import { z } from "zod";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { AppError } from "../errors";
import { requireFlag } from "../features/flags";
import { deleteOrgJson, listOrgJson, writeOrgJson } from "../features/memory";
import { MANAGERS, STAFF, inOrg, requireRole } from "../org/access";
import { UnsafeUrlError, assertSafeOperatorUrl, fetchOperatorUrl } from "../security/ssrf";
import { CUSTOM_PACK_KINDS } from "./custom-packs";
import type { NormalizedSignal, NormalizedSignalBatch, SignalSource } from "./sources/types";
import type { Tx } from "@wos/db";

/**
 * Workspace-configured data feeds (§8): the org points the Lead Engine at a
 * JSON feed it has the rights to use — an open-data portal, a county export,
 * an industry data supplier — declares the field mapping and the signal kind
 * the feed emits, and attests to its usage rights, exactly like the CSV
 * import attestation. The engine then treats the feed like any other source:
 * sync pulls it, normalization is honest about refusals, and the workspace's
 * pack scores only the kinds it declares.
 *
 * Stored in memory_records (scope prefix below) until a proposed migration
 * for lead_engine_custom_feeds is reviewed. URLs are user-supplied, so every
 * fetch goes through the operator-URL SSRF guard: https only, no credentials,
 * no private or loopback hosts, redirects re-checked hop by hop.
 */
export const CUSTOM_FEED_PREFIX = "lead-custom-feed:";
export const CUSTOM_FEED_MAX_PER_ORG = 5;
export const CUSTOM_FEED_MAX_ROWS = 2000;
export const CUSTOM_FEED_MAX_BYTES = 5_000_000;

const fieldName = z.string().trim().min(1).max(60);

export const customFeedConfigSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(3).max(80),
  url: z.string().trim().max(500),
  /** The signal kind every row of this feed is declared to be. */
  kind: z.enum(CUSTOM_PACK_KINDS),
  /** Which JSON field on each row carries what the engine needs. */
  fields: z.object({
    ref: fieldName,
    location: fieldName,
    state: fieldName,
    eventAt: fieldName,
    county: fieldName.optional(),
    lat: fieldName.optional(),
    lon: fieldName.optional(),
    magnitude: fieldName.optional(),
    comments: fieldName.optional(),
  }),
  /** Dotted path to the row array when the payload is wrapped (e.g. "results"). */
  rowsPath: z.string().trim().max(60).optional(),
  licenseName: z.string().trim().min(3).max(120),
  usageRights: z.string().trim().min(8).max(400),
  attest: z.literal(true, { message: "Confirm you have the right to use this feed." }),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CustomFeedConfig = z.infer<typeof customFeedConfigSchema>;

/** Structural validation beyond the schema; first problem wins for a plain message. */
export function validateCustomFeed(config: CustomFeedConfig): string[] {
  const problems: string[] = [];
  try {
    assertSafeOperatorUrl(config.url);
  } catch (e) {
    problems.push(e instanceof UnsafeUrlError ? e.message : "url is not a safe feed address");
  }
  if (config.rowsPath && !/^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+){0,3}$/.test(config.rowsPath)) {
    problems.push("rowsPath must be a short dotted field path, like results or data.items");
  }
  return problems;
}

/** Parsed, schema-valid feed configs for the open tenant transaction. */
export async function customFeedConfigs(tx: Tx): Promise<CustomFeedConfig[]> {
  const rows = await listOrgJson<CustomFeedConfig>(tx, CUSTOM_FEED_PREFIX, CUSTOM_FEED_MAX_PER_ORG * 2);
  const out: CustomFeedConfig[] = [];
  for (const { value } of rows) {
    const parsed = customFeedConfigSchema.safeParse(value);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

type User = { actorUserId: string; orgId: string };

export async function saveCustomFeed(input: User & { config: unknown }): Promise<CustomFeedConfig> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "lead_engine.custom_feed.save");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "lead_engine.custom_feed.save");
    await requireFlag(tx, "lead_engine");
    await requireFlag(tx, "lead_src_custom");
    const parsed = customFeedConfigSchema.safeParse(input.config);
    if (!parsed.success) throw new AppError("VALIDATION", `Custom feed: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`);
    const problems = validateCustomFeed(parsed.data);
    if (problems.length) throw new AppError("VALIDATION", `Custom feed: ${problems[0]}.`);
    const existing = await customFeedConfigs(tx);
    if (!existing.some((f) => f.id === parsed.data.id) && existing.length >= CUSTOM_FEED_MAX_PER_ORG) {
      throw new AppError("QUOTA_EXCEEDED", `Up to ${CUSTOM_FEED_MAX_PER_ORG} data feeds per workspace.`);
    }
    const config: CustomFeedConfig = { ...parsed.data, updatedAt: new Date().toISOString(), createdBy: input.actorUserId };
    await writeOrgJson(tx, input.orgId, `${CUSTOM_FEED_PREFIX}${config.id}`, config, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "lead_engine.custom_feed.save",
      target: `lead_feed:${config.id}`,
      tier: 1,
      outcome: "success",
      metadata: { name: config.name, kind: config.kind, host: new URL(config.url).host },
    });
    return config;
  });
}

export async function listCustomFeeds(input: User) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.custom_feed.list");
    const configs = await customFeedConfigs(tx);
    return configs.map((f) => ({
      id: f.id,
      name: f.name,
      url: f.url,
      kind: f.kind,
      fields: f.fields,
      rowsPath: f.rowsPath ?? null,
      licenseName: f.licenseName,
      usageRights: f.usageRights,
      createdAt: f.createdAt,
      updatedAt: f.updatedAt,
    }));
  });
}

export async function deleteCustomFeed(input: User & { feedId: string }): Promise<{ deleted: true }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "lead_engine.custom_feed.delete");
    await requireFlag(tx, "lead_engine");
    await requireFlag(tx, "lead_src_custom");
    const feed = (await customFeedConfigs(tx)).find((f) => f.id === input.feedId);
    if (!feed) throw new AppError("NOT_FOUND", "Feed not found.");
    await deleteOrgJson(tx, input.orgId, `${CUSTOM_FEED_PREFIX}${input.feedId}`);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "lead_engine.custom_feed.delete",
      target: `lead_feed:${input.feedId}`,
      tier: 1,
      outcome: "success",
      metadata: { name: feed.name, kind: feed.kind },
    });
    return { deleted: true };
  });
}

// ---------- fetch + normalize ----------

const STATE_RE = /^[A-Z]{2}$/;

const asText = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const asNum = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Stable external ref: the feed id plus a hash of the row's declared id. */
export function customFeedRef(feedId: string, ref: string): string {
  return `customfeed:${feedId}:${createHash("sha256").update(ref).digest("hex").slice(0, 24)}`;
}

/** Unwrap the row array: top-level, or a short dotted path like "results". */
export function rowsFromPayload(payload: unknown, rowsPath?: string): unknown[] {
  let node: unknown = payload;
  if (rowsPath) {
    for (const key of rowsPath.split(".")) {
      if (typeof node !== "object" || node === null) return [];
      node = (node as Record<string, unknown>)[key];
    }
  }
  return Array.isArray(node) ? node : [];
}

/**
 * Rows → signals, honestly: anything without a two-letter state, a real date
 * or a place is refused with a plain reason, never guessed at. Rows past the
 * per-fetch cap are refused too, so a runaway feed cannot flood the ledger.
 */
export function normalizeCustomFeedRows(rows: unknown[], feed: CustomFeedConfig): NormalizedSignalBatch {
  const signals: NormalizedSignal[] = [];
  const rejected: { ref: string; reason: string }[] = [];
  const seen = new Set<string>();
  rows.slice(CUSTOM_FEED_MAX_ROWS).forEach((_, i) => rejected.push({ ref: `${feed.name} row ${CUSTOM_FEED_MAX_ROWS + i + 1}`, reason: `over the ${CUSTOM_FEED_MAX_ROWS}-row per-fetch cap` }));
  for (const raw of rows.slice(0, CUSTOM_FEED_MAX_ROWS)) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      rejected.push({ ref: feed.name, reason: "row is not an object" });
      continue;
    }
    const row = raw as Record<string, unknown>;
    const ref = asText(row[feed.fields.ref]) || createHash("sha256").update(JSON.stringify(row)).digest("hex").slice(0, 16);
    const state = asText(row[feed.fields.state]).toUpperCase();
    if (!STATE_RE.test(state)) {
      rejected.push({ ref, reason: `state must be a two-letter code, got "${asText(row[feed.fields.state]).slice(0, 40)}"` });
      continue;
    }
    const eventAt = new Date(asText(row[feed.fields.eventAt]));
    if (Number.isNaN(eventAt.getTime())) {
      rejected.push({ ref, reason: "event date is not a date" });
      continue;
    }
    const location = asText(row[feed.fields.location]).slice(0, 200);
    if (!location) {
      rejected.push({ ref, reason: "row has no place" });
      continue;
    }
    if (seen.has(ref)) {
      rejected.push({ ref, reason: "duplicate id in this feed" });
      continue;
    }
    seen.add(ref);
    const commentField = feed.fields.comments ? asText(row[feed.fields.comments]) : "";
    signals.push({
      kind: feed.kind,
      eventAt,
      location,
      county: (feed.fields.county ? asText(row[feed.fields.county]) : "").replace(/ county$/i, "").slice(0, 80),
      state,
      lat: feed.fields.lat ? asNum(row[feed.fields.lat]) : null,
      lon: feed.fields.lon ? asNum(row[feed.fields.lon]) : null,
      magnitude: feed.fields.magnitude ? asNum(row[feed.fields.magnitude]) : null,
      magnitudeUnit: null,
      comments: (commentField || `${feed.name} record`).slice(0, 400),
      externalRef: customFeedRef(feed.id, ref),
    });
  }
  return { signals, rejected };
}

/**
 * Pull one configured feed. Mock mode never touches the network. Unsafe URLs
 * cannot get this far (save refuses them), but the guard runs again here so a
 * hand-edited store row still cannot reach a private host.
 */
export async function customFeedBatch(feed: CustomFeedConfig, _now: Date, fetchImpl: typeof fetch = fetch): Promise<NormalizedSignalBatch> {
  if (process.env.WOS_MOCK_MODE === "1") return { signals: [], rejected: [] };
  let res: Response;
  try {
    res = await fetchOperatorUrl(feed.url, {}, fetchImpl);
  } catch (e) {
    return { signals: [], rejected: [{ ref: feed.name, reason: e instanceof UnsafeUrlError ? e.message : "feed could not be fetched" }] };
  }
  if (!res.ok) return { signals: [], rejected: [{ ref: feed.name, reason: `feed returned ${res.status}` }] };
  const text = await res.text();
  if (text.length > CUSTOM_FEED_MAX_BYTES) return { signals: [], rejected: [{ ref: feed.name, reason: "feed is over the 5 MB cap" }] };
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return { signals: [], rejected: [{ ref: feed.name, reason: "feed did not return JSON" }] };
  }
  const rows = rowsFromPayload(payload, feed.rowsPath || undefined);
  if (!rows.length) return { signals: [], rejected: [] }; // an empty feed is a quiet day
  return normalizeCustomFeedRows(rows, feed);
}

/**
 * Registry entry for workspace feeds. Unlike the operator-wide adapters, its
 * kinds and availability are per workspace: the engine derives one pseudo-
 * target per configured feed, and the registry status reads the same configs.
 */
export const customFeedSource: SignalSource = {
  id: "custom_feed",
  label: "Your own data feeds",
  dbKind: "custom_feed",
  kinds: [],
  flag: "lead_src_custom",
  license: { name: "Declared per feed by your workspace", url: "" },
  usageRights: "Each feed carries your workspace's own license and usage-rights attestation.",
  confidence: "As published by the configured feed",
  limitations: "A configured feed is only as reliable as its publisher; Nodwright does not verify third-party data.",
  freshness: "As often as the configured feed updates.",
  coverage: "Wherever the configured feed covers.",
  isAvailable: () => true, // availability is per workspace; sync checks for configured feeds
  disabledReason: () => null,
  fetchTargets: () => [], // the engine derives one target per configured feed
  fetch: async (): Promise<NormalizedSignalBatch> => ({ signals: [], rejected: [] }),
};
