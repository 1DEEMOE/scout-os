import { AppError } from "../errors";

/**
 * Batch 3 feature flags. Each one is off unless the env value is exactly "1".
 * Unset, "0", "true", and "yes" all stay off so a deploy cannot turn a feature
 * on by accident.
 */
export const BATCH3_FLAG_ENV = {
  receptionist: "WOS_FLAG_AI_RECEPTIONIST",
  inbox: "WOS_FLAG_UNIFIED_INBOX",
  crew: "WOS_FLAG_CREW_PWA",
  integrations: "WOS_FLAG_INTEGRATION_SCAFFOLD",
} as const;

export type Batch3Flag = keyof typeof BATCH3_FLAG_ENV;

export interface Batch3FlagState {
  receptionist: boolean;
  inbox: boolean;
  crew: boolean;
  integrations: boolean;
}

export function batch3Flags(env: NodeJS.ProcessEnv = process.env): Batch3FlagState {
  return {
    receptionist: env[BATCH3_FLAG_ENV.receptionist] === "1",
    inbox: env[BATCH3_FLAG_ENV.inbox] === "1",
    crew: env[BATCH3_FLAG_ENV.crew] === "1",
    integrations: env[BATCH3_FLAG_ENV.integrations] === "1",
  };
}

export function batch3Enabled(flag: Batch3Flag, env: NodeJS.ProcessEnv = process.env): boolean {
  return batch3Flags(env)[flag];
}

/** Missing flags look like a missing page, not a permission error. */
export function requireBatch3(flag: Batch3Flag, env: NodeJS.ProcessEnv = process.env): void {
  if (!batch3Enabled(flag, env)) throw new AppError("NOT_FOUND", "This feature is turned off.");
}
