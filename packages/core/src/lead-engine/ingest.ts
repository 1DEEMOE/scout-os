import { eq } from "drizzle-orm";
import { intelligenceSources, signalObservations, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import type { NormalizedSignalBatch, SignalSource } from "./sources";

export interface EngineIngestResult {
  sourceId: string;
  added: number;
  duplicates: number;
  rejected: { ref: string; reason: string }[];
}

/**
 * Shared ingestion for every Lead Engine source, modelled on the SPC path:
 * one labelled intelligence_sources row, the deduped signal rows
 * ((tenant_id, external_ref) UNIQUE makes a re-sync a no-op), the row count,
 * and one audit entry. Runs inside the caller's tenant transaction.
 *
 * Proposed migration 0046 widens the intelligence_sources and
 * signal_observations kind CHECKs for the new adapter kinds; until Darian
 * applies it, non-storm kinds are refused loudly by the database (tests cover
 * this). The casts below narrow to the shipped enum so the types stay honest.
 */
export async function ingestEngineSignals(
  tx: Tx,
  input: {
    tenantId: string;
    source: SignalSource;
    batch: NormalizedSignalBatch;
    sourceLabel: string;
    actor: { type: "user" | "system"; id: string };
    action: string;
  },
): Promise<EngineIngestResult> {
  const [src] = await tx
    .insert(intelligenceSources)
    .values({
      tenantId: input.tenantId,
      kind: input.source.dbKind as "noaa_spc_storm_reports",
      label: input.sourceLabel.slice(0, 200),
      usageRights: input.source.usageRights,
      createdBy: input.actor.id,
    })
    .returning({ id: intelligenceSources.id });
  let inserted: { id: string }[] = [];
  if (input.batch.signals.length > 0) {
    inserted = await tx
      .insert(signalObservations)
      .values(
        input.batch.signals.map((s) => ({
          tenantId: input.tenantId,
          sourceId: src!.id,
          // Widened by proposed 0046; the engine kinds are validated upstream.
          kind: s.kind as "hail",
          eventAt: s.eventAt,
          location: s.location,
          county: s.county,
          state: s.state,
          lat: s.lat,
          lon: s.lon,
          magnitude: s.magnitude,
          magnitudeUnit: s.magnitudeUnit,
          comments: s.comments,
          confidence: input.source.confidence,
          limitations: input.source.limitations,
          externalRef: s.externalRef,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: signalObservations.id });
  }
  await tx.update(intelligenceSources).set({ rowCount: inserted.length }).where(eq(intelligenceSources.id, src!.id));
  const result: EngineIngestResult = {
    sourceId: src!.id,
    added: inserted.length,
    duplicates: input.batch.signals.length - inserted.length,
    rejected: input.batch.rejected,
  };
  await recordAudit(tx, {
    tenantId: input.tenantId,
    actorType: input.actor.type,
    actorId: input.actor.id,
    action: input.action,
    target: `intelligence_source:${src!.id}`,
    tier: 1,
    outcome: "success",
    metadata: { source: input.source.id, added: result.added, duplicates: result.duplicates, rejected: result.rejected.length },
  });
  return result;
}
