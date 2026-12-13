import type { SignalKind } from "@wos/db";
import type { FeatureFlag } from "../../features/flags";

/**
 * Signal kinds the Lead Engine understands: the shipped storm kinds plus the
 * M2 adapter kinds. The wider kinds insert into signal_observations only after
 * Darian applies proposed migration 0046, which widens the CHECK; until then
 * the database refuses them loudly (covered by tests).
 */
export type EngineSignalKind =
  | SignalKind
  | "permit"
  | "pest_pressure"
  | "solar_fit"
  | "broadband_gap"
  | "reactivation"
  | "bid_notice";

/** One signal row, normalized to the signal_observations shape. */
export interface NormalizedSignal {
  kind: EngineSignalKind;
  eventAt: Date;
  location: string;
  county: string;
  state: string;
  lat: number | null;
  lon: number | null;
  magnitude: number | null;
  magnitudeUnit: "in" | "mph" | null;
  comments: string;
  externalRef: string;
}

export interface NormalizedSignalBatch {
  signals: NormalizedSignal[];
  /** Rows refused before insert, with a plain reason each. */
  rejected: { ref: string; reason: string }[];
}

/** A geographic target a source knows how to pull (state or state+county). */
export interface SourceTarget {
  state: string;
  county: string;
  label: string;
}

/**
 * A lead signal source. Adapters are declarative: the engine drives fetch and
 * normalize through this contract, and each adapter sits behind its own flag
 * (storms uses the engine flag, the rest have their own).
 */
export interface SignalSource {
  id: string;
  label: string;
  /** intelligence_sources.kind this source's rows are stored under. */
  dbKind: string;
  /** Signal kinds this source emits. */
  kinds: readonly string[];
  /** Feature flag gating the source, or null when the engine flag is enough. */
  flag: FeatureFlag | null;
  /** Public license for the data; empty url for computed models. */
  license: { name: string; url: string };
  usageRights: string;
  confidence: string;
  limitations: string;
  /** How current the data is, in plain language (§8 registry). */
  freshness: string;
  /** Geographic/scope coverage, in plain language (§8 registry). */
  coverage: string;
  /** False when a required env key is missing. */
  isAvailable(): boolean;
  /** Plain reason when unavailable; null when ready. */
  disabledReason(): string | null;
  /** Targets to pull for one org's service area. */
  fetchTargets(area: { states: string[]; counties: { state: string; county: string }[] }): SourceTarget[];
  /** Pull and normalize one target. Mock mode must skip network fetches. */
  fetch(target: SourceTarget, now: Date): Promise<NormalizedSignalBatch>;
}
