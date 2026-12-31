import type { IconName } from "./icons";

/**
 * One map of every destination in a workspace. The sidebar, the phone tabs,
 * the More sheet and the command palette all read from it, so nothing is
 * reachable in one place and missing in another, and pages a role can't open
 * are never offered.
 */
export interface ShellData {
  orgId: string;
  orgName: string;
  role: string;
  isManager: boolean;
  isViewer: boolean;
  hasScout: boolean;
  /** True when the org's industry has an elite pack, unlocking the jobs workspace + dispatch board. */
  hasEliteJobs: boolean;
  waiting: number;
  teammates: { id: string; name: string; active: boolean }[];
  routines: { id: string; name: string; kind: string }[];
  threads: { id: string; title: string }[];
  orgs: { orgId: string; name: string; role: string }[];
  user: { name: string; email: string };
  isPlatformAdmin: boolean;
  /** Batch 2 links. Omitted or false keeps them out of the nav. */
  flags?: {
    weatherOutreach?: boolean;
    complianceReceipt?: boolean;
    monthlyReport?: boolean;
    /** Batch 4 — per-workspace flags from listFeatureFlags, mapped in layout. */
    sequences?: boolean;
    commerce?: boolean;
    chatWidget?: boolean;
    benchmarks?: boolean;
  };
}

export interface NavItem {
  href: string; // relative to /orgs/<id>
  label: string;
  icon?: IconName;
  badge?: number;
  exact?: boolean;
  also?: string[];
  /** Extra words the command palette matches on. */
  keywords?: string;
}

export interface NavGroup {
  id: string;
  title: string;
  icon: IconName;
  items: NavItem[];
}

/** Page path of a href, ignoring an in-page anchor (`/settings#team` → `/settings`). */
function pagePath(base: string, href: string): string {
  return base + href.split("#")[0]!;
}

/**
 * Pages laid out for wide screens (up to 80rem). Decided from the address, not the page's content, so the
 * column has its final width from the first paint and never jumps while the page streams in.
 */
export const WIDE_PAGES = ["", "/scout", "/scout/radar", "/scout/results", "/settings", "/sales"] as const;
export function isWidePage(path: string, base: string): boolean {
  const rest = path.startsWith(base) ? path.slice(base.length).replace(/\/$/, "") : null;
  return rest !== null && (WIDE_PAGES as readonly string[]).includes(rest);
}

export function isActive(path: string, base: string, l: NavItem): boolean {
  // Anchors are current only on their own page. `/settings#team` must not light up on `/settings/front-desk`.
  if (l.href.includes("#")) return path === pagePath(base, l.href);
  if (l.exact) return path === pagePath(base, l.href) || (l.also ?? []).some((h) => path === pagePath(base, h) || path.startsWith(pagePath(base, h) + "/"));
  const href = l.href.split("#")[0]!;
  return [href, ...(l.also ?? [])].some((h) => path === pagePath(base, h) || path.startsWith(pagePath(base, h) + "/"));
}

export interface NavSection {
  id: string;
  title: string;
  items: NavItem[];
}

/**
 * The desktop sidebar and the phone More sheet: destinations grouped by what the owner is trying to do.
 * Every href here is an existing route; nothing is a new page. Items a role cannot open are never offered,
 * and anything not listed stays reachable under More and in the command palette.
 */
export function navSections(d: ShellData): NavSection[] {
  const scout = d.hasScout && !d.isViewer;
  const sections: NavSection[] = [
    {
      id: "overview",
      title: "Overview",
      items: [
        { href: "", label: "Command Center", icon: "today", exact: true, also: ["/chat"], keywords: "today home chat briefing overview dashboard" },
        { href: "/approvals", label: "Approvals", icon: "approvals", badge: d.waiting, keywords: "inbox needs your ok decide" },
        { href: "/tasks", label: "Tasks", icon: "work", keywords: "work jobs tasks to do" },
      ],
    },
  ];
  if (scout) {
    sections.push({
      id: "growth",
      title: "Growth",
      items: [
        { href: "/scout", label: "Lead Finder", icon: "scout", exact: true, keywords: "live opportunity engine leads prospects discovery scan" },
        { href: "/scout/radar", label: "Opportunities", icon: "radar", also: ["/scout/leads", "/scout/opportunities", "/scout/intelligence"], keywords: "live opportunity radar leads prospects businesses found research" },
        { href: "/scout/autopilot", label: "Autopilot", icon: "autopilot", keywords: "acquisition automation drafts follow ups schedule controls" },
        { href: "/scout/results", label: "Results", icon: "results", keywords: "revenue outcomes customers conversion roi cost" },
      ],
    });
  }
  const operations: NavItem[] = [
    { href: "/sales", label: "Customers", icon: "customers", keywords: "deals contacts crm pipeline" },
    { href: "/inbox", label: "Inbox", icon: "leads", keywords: "email messages leads conversations" },
    ...(d.hasEliteJobs
      ? [
          { href: "/jobs", label: "Jobs and quotes", icon: "jobs" as IconName, keywords: "estimates quotes work orders pipeline" },
          { href: "/dispatch", label: "Schedule", icon: "dispatch" as IconName, keywords: "calendar dispatch crew assign day board appointments" },
        ]
      : []),
    { href: "/finance", label: "Invoices and payments", icon: "invoices", keywords: "billing money overdue finance payments invoices" },
    { href: "/reviews", label: "Reviews", icon: "reviews", keywords: "google review request reply" },
  ];
  sections.push({ id: "operations", title: "Operations", items: operations });
  sections.push({
    id: "business",
    title: "Business",
    items: [
      ...(scout ? [{ href: "/analytics", label: "Reports", icon: "results" as IconName, keywords: "analytics numbers reports" }] : []),
      { href: "/settings#team", label: "Team", icon: "customers", keywords: "members invite people roles" },
      { href: "/settings#connections", label: "Integrations", icon: "workspace", keywords: "connect gmail google hubspot stripe apps" },
      { href: "/billing", label: "Plan and billing", icon: "invoices", keywords: "usage subscription payment plan billing" },
      { href: "/settings", label: "Settings", icon: "settings", exact: true, keywords: "preferences pause agents" },
    ],
  });
  return sections;
}

const sectionHrefs = (d: ShellData) => new Set(navSections(d).flatMap((s) => s.items.map((i) => i.href)));

/** The five phone tabs. Short labels for a narrow bar; the sidebar uses the fuller names in navSections. */
export function primaryItems(d: ShellData): NavItem[] {
  const scout = d.hasScout && !d.isViewer;
  return [
    { href: "", label: "Home", icon: "today", exact: true, also: ["/chat"], keywords: "command center today chat briefing overview" },
    { href: "/approvals", label: "Approvals", icon: "approvals", badge: d.waiting, keywords: "inbox needs your ok decide" },
    { href: "/tasks", label: "Tasks", icon: "work", keywords: "work jobs tasks" },
    { href: "/sales", label: "Customers", icon: "customers", keywords: "deals contacts crm" },
    scout
      ? { href: "/scout", label: "Leads", icon: "scout", keywords: "growth lead finder live opportunity engine opportunities prospects" }
      : { href: "/inbox", label: "Inbox", icon: "leads", keywords: "leads email messages" },
  ];
}

/** Everything else, in collapsible groups behind "More". */
function allMoreGroups(d: ShellData): NavGroup[] {
  const scout = d.hasScout && !d.isViewer;
  const routines: NavItem[] = [
    ...d.routines.map((r) => ({ href: r.kind === "morning_briefing" ? "/routines/briefing" : `/routines/${r.id}`, label: r.name, keywords: "routine" })),
    { href: "/routines", label: d.routines.length ? "All routines" : "Set up a routine", exact: true, keywords: "schedule automation briefing" },
  ];
  return [
    ...(d.hasEliteJobs
      ? [
          {
            id: "field-ops",
            title: "Jobs & dispatch",
            icon: "jobs" as IconName,
            items: [
              { href: "/jobs", label: "Jobs", keywords: "estimates quotes work orders pipeline" },
              { href: "/jobs/new", label: "New job", keywords: "intake estimate quote customer" },
              { href: "/dispatch", label: "Dispatch", keywords: "crew schedule assign day board" },
            ],
          },
        ]
      : []),
    {
      id: "teammates",
      title: "Teammates & routines",
      icon: "teammates",
      items: [{ href: "/agents", label: d.teammates.length ? "AI teammates" : "Add your AI teammates", keywords: "agents workforce" }, ...routines],
    },
    {
      id: "library",
      title: "Library",
      icon: "library",
      items: [
        { href: "/chat", label: "Conversations", keywords: "threads history chats" },
        ...(scout ? [{ href: "/inbox", label: "Inbox", keywords: "email messages" }] : []),
        { href: "/finance", label: "Invoices", keywords: "billing money overdue finance payments" },
        ...(d.flags?.commerce ? [{ href: "/estimates", label: "Estimates", keywords: "quotes proposals money send accept pay link" }] : []),
        ...(scout
          ? [
              { href: "/analytics", label: "Analytics", keywords: "reports numbers" },
              { href: "/scout/signals", label: "Storm reports", keywords: "hail wind tornado signals" },
            ]
          : []),
        ...(d.flags?.sequences ? [{ href: "/sequences", label: "Follow-up sequences", keywords: "drip follow up sms call steps nurture" }] : []),
        ...(d.flags?.benchmarks ? [{ href: "/settings/benchmarks", label: "Benchmarks", keywords: "industry average compare conversion response time" }] : []),
      ],
    },
    {
      id: "workspace",
      title: "Workspace",
      icon: "workspace",
      items: [
        { href: "/settings", label: "Settings", exact: true, keywords: "preferences pause agents" },
        { href: "/settings/notifications", label: "Notifications", keywords: "quiet hours alerts cap" },
        { href: "/settings/money", label: "Money digest", keywords: "invoices cap autopay spending" },
        { href: "/goals", label: "This week", keywords: "goals weekly outcome" },
        { href: "/library", label: "Library", keywords: "artifacts notes documents" },
        { href: "/settings#team", label: "Team", keywords: "members invite people roles" },
        { href: "/settings#connections", label: "Integrations", keywords: "connect gmail google hubspot stripe apps" },
        { href: "/settings/front-desk", label: "Front desk", keywords: "booking link appointments agents" },
        ...(d.flags?.chatWidget ? [{ href: "/settings/chat-widget", label: "Website chat", keywords: "widget embed site visitors chat box" }] : []),
        { href: "/reviews", label: "Reviews", keywords: "google review request reply" },
        ...(scout
          ? [
              { href: "/scout/setup", label: "Lead Finder setup", keywords: "service area trade" },
              { href: "/scout/contacts", label: "Contact rules", keywords: "do not contact compliance" },
            ]
          : []),
        { href: "/billing", label: "Plan & billing", keywords: "usage subscription payment" },
        ...(d.flags?.monthlyReport ? [{ href: "/reports/monthly", label: "Monthly results", keywords: "report revenue leads hours" }] : []),
        ...(d.flags?.weatherOutreach && !d.isViewer ? [{ href: "/weather", label: "Weather drafts", keywords: "hail freeze wind outreach" }] : []),
        ...(d.flags?.complianceReceipt && d.isManager ? [{ href: "/compliance", label: "Outbound receipts", keywords: "consent quiet hours sms email call" }] : []),
        { href: "/first-run", label: "First 10 minutes", keywords: "onboarding tour demo" },
        { href: "/memory", label: "What Nodwright knows", keywords: "memory facts forget" },
        ...(d.isViewer ? [] : [{ href: "/opportunities", label: "Suggested actions", keywords: "opportunities reviews schedule weather drafts" }]),
        ...(d.isManager ? [
          { href: "/activity", label: "Activity", keywords: "feed lineage what scout did" },
          { href: "/audit", label: "Audit log", keywords: "history security" },
          { href: "/recovery", label: "Recovery", keywords: "dead letter replay failures" },
        ] : []),
        { href: "/setup", label: "Guided setup", keywords: "onboarding checklist getting started" },
      ],
    },
  ];
}

/** Everything not already in a sidebar section, in collapsible groups behind "More". */
export function moreGroups(d: ShellData): NavGroup[] {
  const placed = sectionHrefs(d);
  return allMoreGroups(d)
    .map((g) => ({ ...g, items: g.items.filter((i) => !placed.has(i.href)) }))
    .filter((g) => g.items.length > 0);
}

/** Where the current page sits, for the header: section, then page. Empty when the page is not in the navigation map. */
export function breadcrumb(d: ShellData, path: string): { label: string; href?: string }[] {
  const base = `/orgs/${d.orgId}`;
  for (const sec of navSections(d)) {
    // A page's own entry wins over an in-page anchor to it (Settings, not Team, on /settings).
    const hit = sec.items.find((i) => !i.href.includes("#") && isActive(path, base, i)) ?? sec.items.find((i) => isActive(path, base, i));
    if (hit) return [{ label: sec.title }, { label: hit.label, href: base + hit.href.split("#")[0] }];
  }
  for (const g of moreGroups(d)) {
    const hit = g.items.find((i) => isActive(path, base, i));
    if (hit) return [{ label: g.title }, { label: hit.label, href: base + hit.href.split("#")[0] }];
  }
  return [];
}

export interface Command {
  id: string;
  label: string;
  group: "Go to" | "Actions" | "Workspaces" | "Recent conversations";
  href?: string;
  action?: "new-chat" | "toggle-rail" | "theme-light" | "theme-dark" | "theme-system" | "sign-out";
  keywords?: string;
}

/** Every page and action, for the Cmd/Ctrl-K palette. */
export function commands(d: ShellData): Command[] {
  const base = `/orgs/${d.orgId}`;
  const seen = new Set<string>();
  const pages: Command[] = [];
  for (const it of [...navSections(d).flatMap((s) => s.items), ...primaryItems(d), ...moreGroups(d).flatMap((g) => g.items)]) {
    if (seen.has(it.href)) continue;
    seen.add(it.href);
    pages.push({ id: `go:${it.href}`, label: it.label, group: "Go to", href: base + it.href, keywords: it.keywords });
  }
  pages.push({ id: "go:/help", label: "Help & install", group: "Go to", href: "/help", keywords: "home screen desktop shortcut app support" });
  if (d.isPlatformAdmin) pages.push({ id: "go:/admin/clients", label: "Client workspaces (admin)", group: "Go to", href: "/admin/clients", keywords: "new client invite create workspace" });
  const actions: Command[] = [
    ...(d.isViewer ? [] : [{ id: "act:new-chat", label: "New chat with Nodwright", group: "Actions" as const, action: "new-chat" as const, keywords: "ask message compose" }]),
    { id: "act:rail", label: "Collapse or expand the sidebar", group: "Actions", action: "toggle-rail", keywords: "rail icons narrow wide" },
    { id: "act:light", label: "Use light theme", group: "Actions", action: "theme-light", keywords: "appearance" },
    { id: "act:dark", label: "Use dark theme", group: "Actions", action: "theme-dark", keywords: "appearance night" },
    { id: "act:system", label: "Match system theme", group: "Actions", action: "theme-system", keywords: "appearance auto" },
    { id: "act:sign-out", label: "Sign out", group: "Actions", action: "sign-out", keywords: "log out leave" },
  ];
  const orgs: Command[] = d.orgs
    .filter((o) => o.orgId !== d.orgId)
    .map((o) => ({ id: `org:${o.orgId}`, label: `Switch to ${o.name}`, group: "Workspaces", href: `/orgs/${o.orgId}`, keywords: "workspace organization" }));
  orgs.push({ id: "org:all", label: "All workspaces", group: "Workspaces", href: "/orgs", keywords: "switch organization create" });
  const threads: Command[] = d.threads.map((t) => ({ id: `thread:${t.id}`, label: t.title, group: "Recent conversations", href: `${base}/chat/${t.id}`, keywords: "chat" }));
  return [...pages, ...actions, ...threads, ...orgs];
}

/** Case-insensitive match on every word of the query, against label and keywords. Best matches first. */
export function filterCommands(all: Command[], query: string): Command[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return all;
  const scored = all
    .map((c) => {
      const label = c.label.toLowerCase();
      const hay = `${label} ${c.keywords ?? ""} ${c.group}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return null;
      const score = label.startsWith(words[0]!) ? 0 : label.includes(words[0]!) ? 1 : 2;
      return { c, score };
    })
    .filter((x): x is { c: Command; score: number } => x !== null);
  return scored.sort((a, b) => a.score - b.score).map((x) => x.c);
}
