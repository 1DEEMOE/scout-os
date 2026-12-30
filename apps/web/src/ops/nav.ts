import type { OpsIconName } from "./icons";

/** Data the shell needs. Pages a person cannot open are omitted from the palette. */
export interface OpsShellData {
  orgId: string;
  orgName: string;
  role: string;
  isManager: boolean;
  isViewer: boolean;
  /** Approvals waiting. Not a notification-center count. */
  waiting: number;
  orgs: { orgId: string; name: string; role: string }[];
  user: { name: string; email: string };
  isPlatformAdmin: boolean;
  /** False on the labeled sample preview, which must not start a real thread. */
  live: boolean;
}

export interface OpsNavItem {
  href: string;
  label: string;
  icon: OpsIconName;
  keywords: string;
  description: string;
  /** Current only on this path, not on a longer sibling. */
  exact?: boolean;
}

export interface OpsCommand {
  id: string;
  label: string;
  group: "Go to" | "Also" | "Actions" | "Workspaces";
  href?: string;
  action?: "ask" | "toggle-rail" | "theme-light" | "theme-dark" | "theme-system" | "sign-out";
  keywords?: string;
}

const PRIMARY: OpsNavItem[] = [
  { href: "", label: "Overview", icon: "overview", keywords: "home today dashboard", description: "What needs you, the day, and the money.", exact: true },
  { href: "/inbox", label: "Inbox", icon: "inbox", keywords: "email mail messages", description: "Mail that still needs a draft or a reply." },
  { href: "/dispatch", label: "Schedule", icon: "schedule", keywords: "dispatch crew calendar day board", description: "Who is out today, and which jobs have no crew." },
  { href: "/jobs", label: "Jobs", icon: "jobs", keywords: "work orders estimates", description: "From the first call through a finished job." },
  { href: "/sales", label: "Customers", icon: "customers", keywords: "contacts deals crm", description: "People, deals, and the work they turned into." },
  { href: "/finance", label: "Estimates & invoices", icon: "money", keywords: "billing invoices quotes money overdue", description: "What is booked, what is owed, and what is overdue." },
  { href: "/claims", label: "Claims", icon: "claims", keywords: "packet photos insurance", description: "Photo packets for a job. Nothing is filed from here." },
  { href: "/reviews", label: "Reviews", icon: "reviews", keywords: "reputation rating", description: "Review requests stay off until a person approves them." },
  { href: "/reception", label: "AI Receptionist", icon: "reception", keywords: "front desk calls booking phone", description: "The front desk that catches calls, texts, and booking requests." },
  { href: "/analytics", label: "Reports", icon: "reports", keywords: "analytics numbers", description: "Where the numbers come from, and what they leave out." },
];

const UTILITY: OpsNavItem[] = [
  { href: "/tasks", label: "Tasks", icon: "tasks", keywords: "work queue jobs running", description: "Work Nodwright is doing, and what is waiting on you." },
  { href: "/settings/notifications", label: "Notifications", icon: "bell", keywords: "quiet hours alerts", description: "When Nodwright may interrupt you.", exact: true },
  { href: "/settings", label: "Settings & integrations", icon: "settings", keywords: "team connections gmail stripe preferences", description: "The workspace, the team, and connected tools.", exact: true },
];

/** Phone bar. The rest lives in More. */
export const OPS_TABS: OpsNavItem[] = PRIMARY.filter((item) => ["Overview", "Inbox", "Schedule", "Jobs"].includes(item.label));

export function opsPrimary(): OpsNavItem[] {
  return PRIMARY;
}

export function opsUtility(): OpsNavItem[] {
  return UTILITY;
}

/** Pages the shorter sidebar does not show, still reachable from search. */
export function opsExtra(data: OpsShellData): OpsNavItem[] {
  const items: OpsNavItem[] = [
    { href: "/approvals", label: "Approvals", icon: "approvals", keywords: "ok decide waiting", description: "Nothing external happens until you allow it." },
    { href: "/agents", label: "AI teammates", icon: "reception", keywords: "agents workforce", description: "The teammates in this workspace." },
    { href: "/billing", label: "Plan & billing", icon: "money", keywords: "subscription usage", description: "The plan for this workspace." },
  ];
  if (!data.isViewer) {
    items.push({ href: "/scout", label: "Lead Finder", icon: "reports", keywords: "leads opportunities prospects", description: "Possible jobs. Nobody is contacted from here." });
  }
  if (data.isManager) {
    items.push(
      { href: "/activity", label: "Activity", icon: "tasks", keywords: "what nodwright did feed", description: "What happened, in order." },
      { href: "/audit", label: "Audit log", icon: "claims", keywords: "history security", description: "The record of who did what." },
    );
  }
  if (data.isPlatformAdmin) {
    items.push({ href: "/admin/clients", label: "Client workspaces", icon: "settings", keywords: "admin provision", description: "Workspaces you operate." });
  }
  return items;
}

export function opsPageMeta(path: string, base: string): { title: string; description: string } {
  const rest = (path.startsWith(base) ? path.slice(base.length) : path).split("?")[0] ?? "";
  const items = [...opsPrimary(), ...opsUtility(), { href: "/approvals", label: "Approvals", description: "Nothing external happens until you allow it." } as OpsNavItem, { href: "/chat", label: "Nodwright", description: "Ask for something. Risky steps still wait for your OK." } as OpsNavItem, { href: "/scout", label: "Lead Finder", description: "Possible jobs. Nobody is contacted from here." } as OpsNavItem];
  const ranked = [...items].sort((a, b) => b.href.length - a.href.length);
  for (const item of ranked) {
    if (item.href === "") {
      if (rest === "" || rest === "/") return { title: item.label, description: item.description };
      continue;
    }
    if (rest === item.href || (!item.exact && (rest.startsWith(item.href + "/") || rest.startsWith(item.href + "#")))) {
      return { title: item.label, description: item.description };
    }
  }
  return { title: "Nodwright", description: "The shop, in one place." };
}

export function opsActive(path: string, base: string, item: OpsNavItem): boolean {
  const current = (path.split("?")[0] ?? "").replace(/\/$/, "");
  const home = base.replace(/\/$/, "");
  if (item.href === "") return current === home;
  const full = `${home}${item.href}`;
  if (item.exact) return current === full;
  return current === full || current.startsWith(full + "/");
}

export function opsCommands(data: OpsShellData): OpsCommand[] {
  const base = `/orgs/${data.orgId}`;
  const pages: OpsCommand[] = [];
  const seen = new Set<string>();
  for (const item of [...opsPrimary(), ...opsUtility()]) {
    seen.add(item.href);
    pages.push({ id: `go:${item.href || "/"}`, label: item.label, group: "Go to", href: base + item.href, keywords: item.keywords });
  }
  const also: OpsCommand[] = [];
  for (const item of opsExtra(data)) {
    if (seen.has(item.href)) continue;
    const href = item.href.startsWith("/admin") ? item.href : base + item.href;
    also.push({ id: `also:${item.href}`, label: item.label, group: "Also", href, keywords: item.keywords });
  }
  also.push({ id: "also:help", label: "Help", group: "Also", href: "/help", keywords: "support install" });
  const actions: OpsCommand[] = [
    ...(data.isViewer || !data.live ? [] : [{ id: "act:ask", label: "Ask Nodwright", group: "Actions" as const, action: "ask" as const, keywords: "chat assistant" }]),
    { id: "act:rail", label: "Collapse or expand the sidebar", group: "Actions", action: "toggle-rail", keywords: "rail icons" },
    { id: "act:light", label: "Use light theme", group: "Actions", action: "theme-light", keywords: "appearance" },
    { id: "act:dark", label: "Use dark theme", group: "Actions", action: "theme-dark", keywords: "appearance night" },
    { id: "act:system", label: "Match system theme", group: "Actions", action: "theme-system", keywords: "appearance auto" },
    { id: "act:sign-out", label: "Sign out", group: "Actions", action: "sign-out", keywords: "log out" },
  ];
  const orgs: OpsCommand[] = data.orgs
    .filter((org) => org.orgId !== data.orgId)
    .map((org) => ({ id: `org:${org.orgId}`, label: `Switch to ${org.name}`, group: "Workspaces" as const, href: `/orgs/${org.orgId}`, keywords: "workspace" }));
  orgs.push({ id: "org:all", label: "All workspaces", group: "Workspaces", href: "/orgs", keywords: "switch" });
  return [...pages, ...also, ...actions, ...orgs];
}

/** Every query word must match. Label prefixes rank first. */
export function filterOpsCommands(all: OpsCommand[], query: string): OpsCommand[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return all;
  const scored = all
    .map((command) => {
      const label = command.label.toLowerCase();
      const hay = `${label} ${command.keywords ?? ""} ${command.group}`.toLowerCase();
      if (!words.every((word) => hay.includes(word))) return null;
      const score = label.startsWith(words[0]!) ? 0 : label.includes(words[0]!) ? 1 : 2;
      return { command, score };
    })
    .filter((row): row is { command: OpsCommand; score: number } => row !== null);
  return scored.sort((a, b) => a.score - b.score).map((row) => row.command);
}
