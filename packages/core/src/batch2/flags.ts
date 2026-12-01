import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { logger } from "../logger";
import { ANY_ROLE, MANAGERS, inOrg, requireRole } from "../org/access";
import { readJson, writeJson } from "./store";

/** Per-workspace flags for batch 2. Missing means off. Separate from any other flag record. */
export const BATCH2_FLAGS = ["payment_fraud", "weather_outreach", "compliance_receipts", "monthly_report", "usage_caps"] as const;
export type Batch2Flag = (typeof BATCH2_FLAGS)[number];

const SCOPE = "batch2:flags";

interface FlagRecord {
  v: 1;
  payment_fraud?: boolean;
  weather_outreach?: boolean;
  compliance_receipts?: boolean;
  monthly_report?: boolean;
  usage_caps?: boolean;
}

export function isBatch2Flag(value: string): value is Batch2Flag {
  return (BATCH2_FLAGS as readonly string[]).includes(value);
}

function parse(raw: FlagRecord | null): Record<Batch2Flag, boolean> {
  const flags = { payment_fraud: false, weather_outreach: false, compliance_receipts: false, monthly_report: false, usage_caps: false };
  if (!raw || raw.v !== 1) return flags;
  for (const flag of BATCH2_FLAGS) flags[flag] = raw[flag] === true;
  return flags;
}

export async function isBatch2On(tx: Tx, flag: Batch2Flag): Promise<boolean> {
  return parse(await readJson<FlagRecord>(tx, SCOPE))[flag];
}

export async function listBatch2Flags(input: { actorUserId: string; orgId: string }): Promise<Record<Batch2Flag, boolean>> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "batch2.flag.list");
    return parse(await readJson<FlagRecord>(tx, SCOPE));
  });
}

export async function setBatch2Flag(input: { actorUserId: string; orgId: string; flag: Batch2Flag; enabled: boolean }): Promise<Record<Batch2Flag, boolean>> {
  if (!isBatch2Flag(input.flag)) throw new AppError("VALIDATION", "Unknown feature.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "batch2.flag.set");
    const next = parse(await readJson<FlagRecord>(tx, SCOPE));
    next[input.flag] = input.enabled;
    await writeJson(tx, input.orgId, SCOPE, { v: 1, ...next }, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "batch2.flag.set",
      target: `feature:${input.flag}`, tier: 1, outcome: "success", metadata: { flag: input.flag, enabled: input.enabled },
    });
    logger.info({ tenantId: input.orgId, flag: input.flag, enabled: input.enabled }, "batch2 flag updated");
    return next;
  });
}
