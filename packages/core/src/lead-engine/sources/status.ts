import { isFlagOn } from "../../features/flags";
import { readOrgJson } from "../../features/memory";
import { inOrg, requireRole, STAFF } from "../../org/access";
import { customFeedConfigs } from "../custom-feeds";
import { resolvePack } from "../custom-packs";
import { ENGINE_CONFIG_SCOPE, type EngineConfig } from "../engine";
import { LEAD_SOURCES, type SignalSource } from "./index";

/**
 * Source registry status (§8/§17): one honest row per acquisition channel —
 * what it is, what it may be used for, how fresh and how broad it is, and
 * whether it is OPERATIONAL, NEEDS CONFIGURATION (an env key the operator
 * must set), or OFF (the workspace flag is off). The engine never promises
 * access to a source that isn't ready, and this is how the product proves it.
 */

/** The sources whose signals a pack actually scores — per-trade relevance. */
export function relevantSourcesForKinds(signalKinds: readonly string[]): SignalSource[] {
  const kinds = new Set(signalKinds);
  return LEAD_SOURCES.filter((s) => s.kinds.some((k) => kinds.has(k)));
}

export type SourceStatus = "operational" | "needs_configuration" | "off";

export interface SourceStatusRow {
  id: string;
  label: string;
  kinds: readonly string[];
  status: SourceStatus;
  /** Plain reason when not operational (missing env key, or the flag to turn on). */
  reason: string | null;
  /** Whether the workspace's configured trade pack scores this source's signals. */
  relevant: boolean;
  license: { name: string; url: string };
  usageRights: string;
  confidence: string;
  limitations: string;
  freshness: string;
  coverage: string;
}

export async function sourceRegistryStatus(input: { actorUserId: string; orgId: string }): Promise<SourceStatusRow[]> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.sources");
    const engineOn = await isFlagOn(tx, "lead_engine");
    // Relevance is judged against the workspace's configured trade pack.
    const raw = await readOrgJson<Partial<EngineConfig>>(tx, ENGINE_CONFIG_SCOPE);
    const pack = await resolvePack(tx, typeof raw?.packId === "string" ? raw.packId : "roofing");
    const relevant = new Set(relevantSourcesForKinds(pack?.signalKinds ?? []).map((s) => s.id));
    const packKinds = new Set(pack?.signalKinds ?? []);
    // Workspace feeds declare their kinds per feed, so the registry row is
    // built from this org's configs, not the static adapter metadata.
    const feeds = await customFeedConfigs(tx);
    const rows: SourceStatusRow[] = [];
    for (const s of LEAD_SOURCES) {
      const flagOn = s.flag === null ? engineOn : await isFlagOn(tx, s.flag);
      if (s.id === "custom_feed") {
        const feedKinds = [...new Set(feeds.map((f) => f.kind))];
        const isRelevant = feeds.some((f) => packKinds.has(f.kind));
        let status: SourceStatus;
        let reason: string | null = null;
        if (!flagOn) {
          status = "off";
          reason = "Turn on the feature flag to use this source.";
        } else if (!feeds.length) {
          status = "needs_configuration";
          reason = "Add a data feed in Settings to use this source.";
        } else {
          status = "operational";
        }
        if (feeds.length > 0 && !isRelevant) {
          reason = reason ? `${reason} Not used by your trade.` : "Not used by your trade.";
        }
        rows.push({
          id: s.id,
          label: s.label,
          kinds: feedKinds,
          status,
          reason,
          relevant: isRelevant,
          license: s.license,
          usageRights: s.usageRights,
          confidence: s.confidence,
          limitations: s.limitations,
          freshness: s.freshness,
          coverage: s.coverage,
        });
        continue;
      }
      const isRelevant = relevant.has(s.id);
      let status: SourceStatus;
      let reason: string | null = null;
      if (!flagOn) {
        status = "off";
        reason = "Turn on the feature flag to use this source.";
      } else if (!s.isAvailable()) {
        status = "needs_configuration";
        reason = s.disabledReason();
      } else {
        status = "operational";
      }
      if (!isRelevant) {
        // Irrelevant to the configured trade: say so, whatever the status.
        reason = reason ? `${reason} Not used by your trade.` : "Not used by your trade.";
      }
      rows.push({
        id: s.id,
        label: s.label,
        kinds: s.kinds,
        status,
        reason,
        relevant: isRelevant,
        license: s.license,
        usageRights: s.usageRights,
        confidence: s.confidence,
        limitations: s.limitations,
        freshness: s.freshness,
        coverage: s.coverage,
      });
    }
    return rows;
  });
}
