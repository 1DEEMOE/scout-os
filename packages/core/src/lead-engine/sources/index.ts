import { broadbandSource } from "./broadband";
import { permitsSource } from "./permits";
import { pestSource } from "./pest";
import { reactivationSource } from "./reactivation";
import { solarSource } from "./solar";
import { stormsSource } from "./storms";
import type { SignalSource } from "./types";

export * from "./types";
export { broadbandSource, normalizeBroadbandRows, type BroadbandRow } from "./broadband";
export { permitsSource, normalizePermitRows, permitRef, type PermitRow } from "./permits";
export { pestSource, pestPressureBatch, pestPressureIndex } from "./pest";
export { reactivationSource } from "./reactivation";
export { solarSource, normalizeSolarFit, type SolarFitRow } from "./solar";
export { stormsSource } from "./storms";

export const LEAD_SOURCES: readonly SignalSource[] = [stormsSource, permitsSource, pestSource, solarSource, broadbandSource, reactivationSource];

export function leadSource(id: string): SignalSource | null {
  return LEAD_SOURCES.find((s) => s.id === id) ?? null;
}
