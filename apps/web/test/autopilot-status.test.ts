import { describe, expect, it } from "vitest";
import { approvalDaysLeft, capabilityStatus, eventLabel, humanCategory, plainReason, type StatusInput } from "../src/app/orgs/[orgId]/scout/autopilot/status";

const base: StatusInput = { settings: { researchAutomation: false, messagePreparation: false, communicationExecution: false, followupAutomation: false }, schedule: { enabled: false, paused: false }, hostedScanning: false, liveSending: false, approvedCategories: 0, draftsAwaiting: 0 };
const withOn = (o: Partial<StatusInput["settings"]>, rest: Partial<StatusInput> = {}): StatusInput => ({ ...base, ...rest, settings: { ...base.settings, ...o } });

describe("capability status is computed from stored state, never from the switch alone", () => {
  it("everything defaults to off", () => {
    for (const k of ["discovery", "research", "message_preparation", "communication", "followup"] as const) expect(capabilityStatus(k, base).kind).toBe("off");
  });
  it("on without an approved category is blocked, not ready", () => {
    expect(capabilityStatus("research", withOn({ researchAutomation: true })).kind).toBe("unavailable");
    expect(capabilityStatus("message_preparation", withOn({ messagePreparation: true })).kind).toBe("unavailable");
    expect(capabilityStatus("research", withOn({ researchAutomation: true }, { approvedCategories: 1 })).kind).toBe("ready");
  });
  it("follow-ups are unavailable while draft preparation is off", () => {
    expect(capabilityStatus("followup", withOn({ followupAutomation: true }, { approvedCategories: 1 })).kind).toBe("unavailable");
  });
  it("sending is test-only while live sending does not exist, and ready only when it does", () => {
    expect(capabilityStatus("communication", withOn({ communicationExecution: true })).kind).toBe("test");
    expect(capabilityStatus("communication", withOn({ communicationExecution: true }, { liveSending: true })).kind).toBe("ready");
  });
  it("a saved schedule nothing runs is not 'ready'", () => {
    expect(capabilityStatus("discovery", { ...base, schedule: { enabled: true, paused: false } }).kind).toBe("unavailable");
    expect(capabilityStatus("discovery", { ...base, schedule: { enabled: true, paused: true } }).kind).toBe("paused");
    expect(capabilityStatus("discovery", { ...base, schedule: { enabled: true, paused: false }, hostedScanning: true }).kind).toBe("ready");
  });
  it("drafts awaiting a decision are surfaced", () => {
    expect(capabilityStatus("message_preparation", withOn({ messagePreparation: true }, { approvedCategories: 1, draftsAwaiting: 2 })).label).toBe("Awaiting your decision");
  });
});

describe("wording helpers", () => {
  it("never shows a stored identifier as it is", () => { expect(humanCategory("taxi_service")).toBe("Taxi service"); });
  it("a send in this release is labelled a test send", () => {
    expect(eventLabel({ control: "communication", action: "send", outcome: "performed" }, false)).toBe("Test send recorded");
    expect(eventLabel({ control: "communication", action: "send", outcome: "performed" }, true)).toBe("Done");
    expect(eventLabel({ control: "research", action: "x", outcome: "blocked" }, false)).toBe("Blocked");
  });
  it("recorded reasons show the names people see", () => { expect(plainReason("You changed: messagePreparation")).toBe("You changed: Prepare drafts"); expect(plainReason("Blocked: no category")).toBe("Blocked: no category"); });
  it("approval days left never goes negative and has no value without an approval time", () => {
    const now = Date.parse("2026-12-10T00:00:00Z");
    expect(approvalDaysLeft(null, 7, now)).toBeNull();
    expect(approvalDaysLeft("2026-12-09T00:00:00Z", 7, now)).toBe(6);
    expect(approvalDaysLeft("2026-11-01T00:00:00Z", 7, now)).toBe(0);
  });
});
