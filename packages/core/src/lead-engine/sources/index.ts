import { broadbandSource } from "./broadband";
import { permitsSource } from "./permits";
import { pestSource } from "./pest";
import { reactivationSource } from "./reactivation";
import { samGovSource } from "./sam-gov";
import { solarSource } from "./solar";
import { stormsSource } from "./storms";
import { customFeedSource } from "../custom-feeds";
import type { SignalSource } from "./types";

export * from "./types";
export { broadbandSource, normalizeBroadbandRows, type BroadbandRow } from "./broadband";
export {
  isSocrataUrl,
  normalizePermitRows,
  permitRef,
  permitsSource,
  resolveSocrataFields,
  socrataQueryUrl,
  socrataRowsToPermits,
  type PermitRow,
  type SocrataFieldMap,
} from "./permits";
export { pestSource, pestPressureBatch, pestPressureIndex } from "./pest";
export { reactivationSource } from "./reactivation";
export { normalizeSamNotices, samGovSource, samQueryUrl, type SamNotice } from "./sam-gov";
export { solarSource, normalizeSolarFit, type SolarFitRow } from "./solar";
export { stormsSource } from "./storms";

export const LEAD_SOURCES: readonly SignalSource[] = [stormsSource, permitsSource, pestSource, solarSource, broadbandSource, reactivationSource, samGovSource, customFeedSource];

export function leadSource(id: string): SignalSource | null {
  return LEAD_SOURCES.find((s) => s.id === id) ?? null;
}
export * from "./status";
