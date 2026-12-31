import { describe, expect, it } from "vitest";
import { breadcrumb, commands, filterCommands, isActive, isWidePage, moreGroups, navSections, primaryItems, type ShellData } from "../src/app/orgs/[orgId]/nav-model";
import { isPlatformAdmin } from "../src/server/platform-admin";

const d = (over: Partial<ShellData> = {}): ShellData => ({
  orgId: "o1",
  orgName: "Peachtree Roofing",
  role: "owner",
  isManager: true,
  isViewer: false,
  hasScout: true,
  hasEliteJobs: false,
  waiting: 3,
  teammates: [],
  routines: [{ id: "r1", name: "Morning briefing", kind: "morning_briefing" }],
  threads: [{ id: "t1", title: "Chase overdue invoices" }],
  orgs: [{ orgId: "o1", name: "Peachtree Roofing", role: "owner" }, { orgId: "o2", name: "Second Co", role: "member" }],
  user: { name: "Olivia", email: "o@x.test" },
  isPlatformAdmin: false,
  ...over,
});

describe("navigation model", () => {
  it("has exactly five phone tabs, each with an icon", () => {
    const p = primaryItems(d());
    expect(p.map((i) => i.label)).toEqual(["Home", "Approvals", "Tasks", "Customers", "Leads"]);
    expect(p.every((i) => i.icon)).toBe(true);
    expect(p[1]!.badge).toBe(3);
  });
  it("orgs without Scout (and viewers) get Inbox as the fifth tab, never a Scout link", () => {
    expect(primaryItems(d({ hasScout: false }))[4]!.label).toBe("Inbox");
    expect(primaryItems(d({ isViewer: true, role: "viewer" }))[4]!.label).toBe("Inbox");
  });
  it("the sidebar is four sections of existing destinations, with no destination listed twice", () => {
    const s = navSections(d());
    expect(s.map((x) => x.title)).toEqual(["Overview", "Growth", "Operations", "Business"]);
    expect(s[1]!.items.map((i) => i.label)).toEqual(["Lead Finder", "Opportunities", "Autopilot", "Results"]);
    const placed = s.flatMap((x) => x.items.map((i) => i.href));
    const more = moreGroups(d()).flatMap((g) => g.items.map((i) => i.href));
    expect(new Set(placed).size).toBe(placed.length);
    expect(placed.filter((h) => more.includes(h))).toEqual([]);
    expect(s.flatMap((x) => x.items).every((i) => i.icon)).toBe(true);
  });
  it("Growth is for roles that can use Lead Finder; field operations only where the industry has them", () => {
    expect(navSections(d({ hasScout: false })).map((x) => x.title)).toEqual(["Overview", "Operations", "Business"]);
    expect(navSections(d({ isViewer: true, role: "viewer" })).map((x) => x.title)).not.toContain("Growth");
    const ops = (x: ShellData) => navSections(x).find((s) => s.id === "operations")!.items.map((i) => i.label);
    expect(ops(d())).not.toContain("Jobs and quotes");
    expect(ops(d({ hasEliteJobs: true }))).toEqual(expect.arrayContaining(["Jobs and quotes", "Schedule"]));
  });
  it("route preservation: every destination that was reachable before is still reachable", () => {
    const full = d({ hasEliteJobs: true, flags: { monthlyReport: true, weatherOutreach: true, complianceReceipt: true } });
    const reachable = new Set([...navSections(full).flatMap((x) => x.items), ...primaryItems(full), ...moreGroups(full).flatMap((g) => g.items)].map((i) => i.href));
    const before = ["", "/approvals", "/tasks", "/sales", "/scout", "/inbox", "/chat", "/finance", "/analytics", "/scout/signals", "/settings", "/settings/notifications", "/settings/money", "/goals", "/library", "/settings#team", "/settings#connections", "/settings/front-desk", "/reviews", "/scout/setup", "/scout/contacts", "/billing", "/first-run", "/memory", "/opportunities", "/activity", "/audit", "/recovery", "/setup", "/routines", "/agents", "/jobs", "/jobs/new", "/dispatch", "/reports/monthly", "/weather", "/compliance"];
    // /chat is the Command Center's own thread view, so it is reached through that item's `also`.
    const via = new Set(navSections(full).flatMap((x) => x.items.flatMap((i) => i.also ?? [])));
    for (const h of before) expect(reachable.has(h) || via.has(h), h).toBe(true);
  });
  it("shows batch 2 links only when that flag is on", () => {
    const off = moreGroups(d()).flatMap((g) => g.items.map((i) => i.label));
    expect(off).not.toContain("Monthly results");
    expect(off).not.toContain("Weather drafts");
    expect(off).not.toContain("Outbound receipts");
    const on = moreGroups(d({ flags: { monthlyReport: true, weatherOutreach: true, complianceReceipt: true } })).flatMap((g) => g.items.map((i) => i.label));
    expect(on).toEqual(expect.arrayContaining(["Monthly results", "Weather drafts", "Outbound receipts"]));
    const viewer = moreGroups(d({ isViewer: true, role: "viewer", isManager: false, flags: { weatherOutreach: true, complianceReceipt: true } })).flatMap((g) => g.items.map((i) => i.label));
    expect(viewer).not.toContain("Weather drafts");
    expect(viewer).not.toContain("Outbound receipts");
  });
  it("shows batch 4 links only when that flag is on", () => {
    const off = moreGroups(d()).flatMap((g) => g.items.map((i) => i.label));
    for (const l of ["Estimates", "Follow-up sequences", "Website chat", "Benchmarks"]) expect(off).not.toContain(l);
    const on = moreGroups(d({ flags: { sequences: true, commerce: true, chatWidget: true, benchmarks: true } })).flatMap((g) => g.items.map((i) => i.label));
    expect(on).toEqual(expect.arrayContaining(["Estimates", "Follow-up sequences", "Website chat", "Benchmarks"]));
    // ...and the command palette reaches them.
    const labels = commands(d({ flags: { sequences: true, commerce: true, chatWidget: true, benchmarks: true } })).map((c) => c.label);
    expect(labels).toEqual(expect.arrayContaining(["Estimates", "Follow-up sequences", "Website chat", "Benchmarks"]));
  });
  it("keeps routines, conversations and the long tail behind More; the everyday pages are sectioned", () => {
    const labels = moreGroups(d()).flatMap((g) => g.items.map((i) => i.label));
    for (const l of ["Morning briefing", "Conversations", "Notifications", "Audit log"]) expect(labels).toContain(l);
    const sectioned = navSections(d()).flatMap((x) => x.items.map((i) => i.label));
    for (const l of ["Invoices and payments", "Plan and billing", "Integrations", "Team", "Settings"]) expect(sectioned).toContain(l);
  });
  it("never offers a page the role can't open", () => {
    const viewer = d({ isViewer: true, role: "viewer", isManager: false });
    const everything = [...navSections(viewer).flatMap((x) => x.items), ...primaryItems(viewer), ...moreGroups(viewer).flatMap((g) => g.items)].map((i) => i.label);
    for (const l of ["Lead Finder", "Live Opportunity Engine", "Acquisition Autopilot", "Autopilot", "Leads", "Results", "Reports", "Analytics", "Audit log", "Storm reports", "Lead Finder setup"]) expect(everything).not.toContain(l);
    const labels = commands(viewer).map((c) => c.label);
    expect(labels).not.toContain("Audit log");
    expect(labels).not.toContain("New chat with Nodwright");
    expect(labels).not.toContain("Client workspaces (admin)");
  });
  it("the palette reaches every sidebar destination, once", () => {
    const s = d();
    const hrefs = commands(s).filter((c) => c.group === "Go to").map((c) => c.href);
    for (const i of [...navSections(s).flatMap((x) => x.items), ...primaryItems(s), ...moreGroups(s).flatMap((g) => g.items)]) expect(hrefs).toContain(`/orgs/o1${i.href}`);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(commands(s).map((c) => c.label)).toContain("Switch to Second Co");
  });
  it("palette search: every word must match; label prefixes rank first", () => {
    const all = commands(d());
    expect(filterCommands(all, "invo")[0]!.label).toBe("Invoices and payments");
    expect(filterCommands(all, "dark theme").map((c) => c.label)).toEqual(["Use dark theme"]);
    expect(filterCommands(all, "gmail")[0]!.label).toBe("Integrations"); // matched on keywords
    expect(filterCommands(all, "qqqq")).toEqual([]);
    expect(filterCommands(all, "  ")).toHaveLength(all.length);
  });
  it("active state: Command Center covers chat threads; anchors match their page", () => {
    const base = "/orgs/o1";
    const [today] = navSections(d())[0]!.items;
    expect(isActive("/orgs/o1", base, today!)).toBe(true);
    expect(isActive("/orgs/o1/chat/t1", base, today!)).toBe(true);
    expect(isActive("/orgs/o1/tasks", base, today!)).toBe(false);
    expect(isActive("/orgs/o1/settings", base, { href: "/settings#team", label: "Team" })).toBe(true);
    expect(isActive("/orgs/o1/settings/front-desk", base, { href: "/settings#team", label: "Team" })).toBe(false);
    expect(isActive("/orgs/o1/settings/front-desk", base, { href: "/settings/front-desk", label: "Front desk" })).toBe(true);
    expect(isActive("/orgs/o1/settings/front-desk", base, { href: "/settings", label: "Settings", exact: true })).toBe(false);
  });
});

describe("Lead Finder structure", () => {
  it("lists the leads workspace and detail under Opportunities, not under the overview", () => {
    const items = navSections(d()).flatMap((x) => x.items);
    const opp = items.find((i) => i.label === "Opportunities")!;
    const engine = items.find((i) => i.label === "Lead Finder")!;
    for (const path of ["/orgs/o1/scout/leads", "/orgs/o1/scout/opportunities/abc", "/orgs/o1/scout/radar"]) expect(isActive(path, "/orgs/o1", opp), path).toBe(true);
    expect(isActive("/orgs/o1/scout", "/orgs/o1", engine)).toBe(true);
    expect(isActive("/orgs/o1/scout/leads", "/orgs/o1", engine)).toBe(false);
  });
});

describe("header breadcrumb", () => {
  it("names the section and the page, and is empty for unmapped pages", () => {
    expect(breadcrumb(d(), "/orgs/o1/scout/results").map((c) => c.label)).toEqual(["Growth", "Results"]);
    expect(breadcrumb(d(), "/orgs/o1/scout/intelligence/p1").map((c) => c.label)).toEqual(["Growth", "Opportunities"]);
    expect(breadcrumb(d(), "/orgs/o1/chat/t1").map((c) => c.label)).toEqual(["Overview", "Command Center"]);
    expect(breadcrumb(d(), "/orgs/o1/finance").map((c) => c.label)).toEqual(["Operations", "Invoices and payments"]);
    expect(breadcrumb(d(), "/orgs/o1/audit").length).toBe(2); // a More page still gets a trail
    expect(breadcrumb(d(), "/orgs/o1/nowhere")).toEqual([]);
    expect(breadcrumb(d(), "/orgs/o1/settings").map((c) => c.label)).toEqual(["Business", "Settings"]); // the page, not its #team anchor
  });
  it("never shows a section the role cannot open", () => {
    expect(breadcrumb(d({ isViewer: true, role: "viewer" }), "/orgs/o1/scout/results")).toEqual([]);
  });
});

describe("platform admin", () => {
  const user = { id: "u-123", email: "darian@x.test", emailVerified: true };
  it("is nobody by default", () => {
    delete process.env.WOS_PLATFORM_ADMIN_USER_IDS;
    delete process.env.WOS_PLATFORM_ADMIN_EMAILS;
    expect(isPlatformAdmin(user)).toBe(false);
    expect(isPlatformAdmin(null)).toBe(false);
  });
  it("honours user ids, and emails only once verified", () => {
    process.env.WOS_PLATFORM_ADMIN_EMAILS = "Darian@x.test";
    expect(isPlatformAdmin(user)).toBe(true);
    expect(isPlatformAdmin({ ...user, emailVerified: false })).toBe(false);
    delete process.env.WOS_PLATFORM_ADMIN_EMAILS;
    process.env.WOS_PLATFORM_ADMIN_USER_IDS = "other, u-123";
    expect(isPlatformAdmin({ ...user, emailVerified: false })).toBe(true);
    delete process.env.WOS_PLATFORM_ADMIN_USER_IDS;
  });
});

describe("wide pages", () => {
  it("are chosen by address, so the column width is right from the first paint", () => {
    const base = "/orgs/o1";
    for (const p of ["", "/", "/scout", "/scout/radar", "/scout/results", "/settings", "/sales"]) expect(isWidePage(`${base}${p}`, base), p).toBe(true);
    for (const p of ["/approvals", "/inbox", "/scout/autopilot", "/scout/leads", "/settings/notifications", "/sales/new", "/chat"]) expect(isWidePage(`${base}${p}`, base), p).toBe(false);
    expect(isWidePage("/orgs/o2/scout", base)).toBe(false);
  });
});
