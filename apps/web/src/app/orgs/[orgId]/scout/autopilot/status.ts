/**
 * What each Autopilot capability is doing right now, in plain words, from stored state only.
 * A switch being on is a setting, not a promise: each status says what actually stands in the way or what will happen.
 * States the data model cannot express are not invented: there is no "failed" for a capability (only per-attempt events),
 * and no "paused" except for scheduled discovery.
 */
export type CapabilityKey = "discovery" | "research" | "message_preparation" | "communication" | "followup";
export type StatusKind = "off" | "ready" | "unavailable" | "awaiting" | "test" | "paused";

export interface StatusInput {
  settings: { researchAutomation: boolean; messagePreparation: boolean; communicationExecution: boolean; followupAutomation: boolean };
  schedule: { enabled: boolean; paused: boolean };
  hostedScanning: boolean;
  liveSending: boolean;
  approvedCategories: number;
  draftsAwaiting: number;
}
export interface CapabilityStatus { kind: StatusKind; label: string; detail: string }

const NO_CATEGORY = "No customer category is approved yet, so nothing can run. Approve one under Acquisition rules.";

export function capabilityStatus(key: CapabilityKey, i: StatusInput): CapabilityStatus {
  switch (key) {
    case "discovery":
      if (!i.schedule.enabled) return { kind: "off", label: "Off", detail: "No scheduled scans. You can still scan by hand from Businesses found." };
      if (i.schedule.paused) return { kind: "paused", label: "Paused", detail: "Scheduling is paused, so no scan becomes due." };
      if (!i.hostedScanning) return { kind: "unavailable", label: "Set up, not running", detail: "The schedule is saved, but nothing in this environment runs it yet." };
      return { kind: "ready", label: "Ready", detail: "Scans run on your schedule." };
    case "research":
      if (!i.settings.researchAutomation) return { kind: "off", label: "Off", detail: "No business is researched automatically." };
      if (i.approvedCategories === 0) return { kind: "unavailable", label: "On, but blocked", detail: NO_CATEGORY };
      return { kind: "ready", label: "Ready", detail: "Researches approved categories when you choose Queue research now. Nothing starts it on its own yet." };
    case "message_preparation":
      if (!i.settings.messagePreparation) return { kind: "off", label: "Off", detail: "No drafts are prepared." };
      if (i.approvedCategories === 0) return { kind: "unavailable", label: "On, but blocked", detail: NO_CATEGORY };
      if (i.draftsAwaiting > 0) return { kind: "awaiting", label: "Awaiting your decision", detail: `${i.draftsAwaiting} draft${i.draftsAwaiting === 1 ? " is" : "s are"} waiting for you to approve or reject.` };
      return { kind: "ready", label: "Ready", detail: "Prepares a draft when you ask for one. Each draft needs your approval." };
    case "communication":
      if (!i.settings.communicationExecution) return { kind: "off", label: "Off", detail: "Approved drafts are not handed to any provider." };
      if (!i.liveSending) return { kind: "test", label: "Test mode only", detail: "Approved drafts go to a labelled test provider. Nothing reaches the business." };
      return { kind: "ready", label: "Ready", detail: "Approved drafts are sent, if permission is still on record." };
    case "followup":
      if (!i.settings.followupAutomation) return { kind: "off", label: "Off", detail: "No follow-up drafts are prepared." };
      if (!i.settings.messagePreparation) return { kind: "unavailable", label: "On, but unavailable", detail: "Follow-ups need Prepare drafts to be on." };
      if (i.approvedCategories === 0) return { kind: "unavailable", label: "On, but blocked", detail: NO_CATEGORY };
      return { kind: "ready", label: "Ready", detail: "Prepares follow-up drafts when you choose Prepare follow-ups now. Each needs your approval." };
  }
}

/** "taxi_service" becomes "Taxi service". Identifiers are never shown to the customer as they are stored. */
export function humanCategory(c: string): string {
  const t = c.replace(/_/g, " ").trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : c;
}

export const EVENT_OUTCOME: Record<string, string> = { performed: "Done", blocked: "Blocked", skipped: "Skipped", recommended: "Suggested" };

/** The label for an activity entry. A send in this release only reaches the test provider, and says so. */
export function eventLabel(e: { control: string; action: string; outcome: string }, liveSending: boolean): string {
  if (e.control === "communication" && e.outcome === "performed" && !liveSending) return "Test send recorded";
  return EVENT_OUTCOME[e.outcome] ?? e.outcome;
}

/** Whole days left on an approval, or null when it has no approval time. Never negative: an expired approval says expired. */
export function approvalDaysLeft(decidedAt: string | null, validDays: number, now: number): number | null {
  if (!decidedAt) return null;
  const left = validDays - (now - new Date(decidedAt).getTime()) / 86_400_000;
  return Math.max(0, Math.ceil(left));
}

const SETTING_NAMES: Record<string, string> = { researchAutomation: "Research businesses", messagePreparation: "Prepare drafts", communicationExecution: "Send approved drafts", followupAutomation: "Prepare follow-ups", approvedCategories: "approved categories", dailyDraftLimit: "drafts per day", dailySendLimit: "sends per day", dailyResearchLimit: "research per day", followupAfterDays: "days before a follow-up" };
/** Replaces stored setting names inside a recorded reason with the names the person sees. The recorded reason itself is unchanged. */
export function plainReason(reason: string): string {
  return reason.replace(/\b(researchAutomation|messagePreparation|communicationExecution|followupAutomation|approvedCategories|dailyDraftLimit|dailySendLimit|dailyResearchLimit|followupAfterDays)\b/g, (m) => SETTING_NAMES[m] ?? m);
}
