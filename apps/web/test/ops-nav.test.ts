import { describe, expect, it } from "vitest";
import { opsCenterEnabled } from "../src/ops/flag";
import { filterOpsCommands, opsActive, opsCommands, opsExtra, opsPageMeta, opsPrimary, opsUtility, type OpsShellData } from "../src/ops/nav";

const data = (over: Partial<OpsShellData> = {}): OpsShellData => ({
  orgId: "o1",
  orgName: "Sample Glass Co",
  role: "owner",
  isManager: true,
  isViewer: false,
  waiting: 2,
  orgs: [
    { orgId: "o1", name: "Sample Glass Co", role: "owner" },
    { orgId: "o2", name: "Second Co", role: "member" },
  ],
  user: { name: "Ada", email: "ada@x.test" },
  isPlatformAdmin: false,
  live: true,
  ...over,
});

describe("ops flag", () => {
  it("stays off unless explicitly enabled", () => {
    expect(opsCenterEnabled({})).toBe(false);
    expect(opsCenterEnabled({ WOS_OPS_CENTER: "" })).toBe(false);
    expect(opsCenterEnabled({ WOS_OPS_CENTER: "0" })).toBe(false);
    expect(opsCenterEnabled({ WOS_OPS_CENTER: "off" })).toBe(false);
    expect(opsCenterEnabled({ WOS_OPS_CENTER: "1" })).toBe(true);
    expect(opsCenterEnabled({ WOS_OPS_CENTER: " TRUE " })).toBe(true);
    expect(opsCenterEnabled({ WOS_OPS_CENTER: "on" })).toBe(true);
  });
});

describe("ops navigation", () => {
  it("uses the shop nav, in order, then the utility row", () => {
    expect(opsPrimary().map((item) => item.label)).toEqual([
      "Overview",
      "Inbox",
      "Schedule",
      "Jobs",
      "Customers",
      "Estimates & invoices",
      "Claims",
      "Reviews",
      "AI Receptionist",
      "Reports",
    ]);
    expect(opsUtility().map((item) => item.label)).toEqual(["Tasks", "Notifications", "Settings & integrations"]);
  });

  it("keeps manager-only pages out of a viewer's palette", () => {
    const labels = opsCommands(data({ isViewer: true, isManager: false, role: "viewer" })).map((command) => command.label);
    for (const hidden of ["Audit log", "Activity", "Lead Finder", "Ask Nodwright"]) expect(labels).not.toContain(hidden);
    expect(labels).toContain("Overview");
    expect(labels).toContain("Inbox");
  });

  it("reaches every sidebar destination once, plus the pages the sidebar does not show", () => {
    const hrefs = opsCommands(data()).filter((command) => command.group === "Go to").map((command) => command.href);
    for (const item of [...opsPrimary(), ...opsUtility()]) expect(hrefs).toContain(`/orgs/o1${item.href}`);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(opsExtra(data()).map((item) => item.label)).toEqual(expect.arrayContaining(["Approvals", "Lead Finder", "Audit log"]));
    expect(opsCommands(data()).map((command) => command.label)).toContain("Switch to Second Co");
  });

  it("matches every word and ranks a label prefix first", () => {
    const all = opsCommands(data());
    expect(filterOpsCommands(all, "invo")[0]!.label).toBe("Estimates & invoices");
    expect(filterOpsCommands(all, "dark theme").map((command) => command.label)).toEqual(["Use dark theme"]);
    expect(filterOpsCommands(all, "gmail")[0]!.label).toBe("Settings & integrations");
    expect(filterOpsCommands(all, "qqqq")).toEqual([]);
  });

  it("highlights overview only on the home path, and settings only on its own page", () => {
    const base = "/orgs/o1";
    const overview = opsPrimary()[0]!;
    const settings = opsUtility()[2]!;
    const notifications = opsUtility()[1]!;
    expect(opsActive("/orgs/o1", base, overview)).toBe(true);
    expect(opsActive("/orgs/o1/inbox", base, overview)).toBe(false);
    expect(opsActive("/orgs/o1/settings", base, settings)).toBe(true);
    expect(opsActive("/orgs/o1/settings/notifications", base, settings)).toBe(false);
    expect(opsActive("/orgs/o1/settings/notifications", base, notifications)).toBe(true);
    expect(opsActive("/orgs/o1/jobs/job-1", base, opsPrimary()[3]!)).toBe(true);
  });

  it("names the page from the path", () => {
    expect(opsPageMeta("/orgs/o1", "/orgs/o1").title).toBe("Overview");
    expect(opsPageMeta("/orgs/o1/finance", "/orgs/o1").title).toBe("Estimates & invoices");
    expect(opsPageMeta("/orgs/o1/settings/notifications", "/orgs/o1").title).toBe("Notifications");
    expect(opsPageMeta("/ops-preview", "/ops-preview").title).toBe("Overview");
  });
});
