"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { BrandMark } from "../app/brand-mark";
import { RAIL_KEY } from "../app/boot";
import { SignOutButton } from "../app/sign-out-button";
import { ThemeToggle } from "../app/theme";
import { OpsIcon } from "./icons";
import { OPS_TABS, opsActive, opsPageMeta, opsPrimary, opsUtility, type OpsNavItem, type OpsShellData } from "./nav";

export const OPEN_OPS_PALETTE = "ops:open-palette";
export const OPEN_OPS_ASK = "ops:ask";
export const TOGGLE_OPS_RAIL = "ops:toggle-rail";

function writeFlag(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? "1" : "0");
  } catch {
    // The choice lasts for this page only.
  }
}

const row = "group relative flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm transition-colors duration-150";
const quiet = "text-chrome-muted hover:bg-chrome-soft hover:text-chrome-ink";
const current = "bg-chrome-soft font-medium text-chrome-ink shadow-[inset_2px_0_0_var(--color-chrome-accent)]";
const tip =
  "rail:pointer-events-none rail:absolute rail:left-full rail:top-1/2 rail:z-50 rail:ml-3 rail:-translate-y-1/2 rail:rounded-lg rail:bg-ink rail:px-2.5 rail:py-1 rail:text-sm rail:font-normal rail:text-paper rail:opacity-0 rail:shadow-[var(--shadow-raised)] rail:group-hover:opacity-100 rail:group-focus:opacity-100";

function itemHref(data: OpsShellData, item: OpsNavItem): string {
  if (data.live) return `/orgs/${data.orgId}${item.href}`;
  return item.href === "" ? "/ops-preview" : `/ops-preview#${item.href.slice(1)}`;
}

function NavLink({ data, path, item, onNavigate }: { data: OpsShellData; path: string; item: OpsNavItem; onNavigate?: () => void }) {
  const base = data.live ? `/orgs/${data.orgId}` : "/ops-preview";
  const active = opsActive(path, base, item);
  return (
    <a href={itemHref(data, item)} onClick={onNavigate} aria-current={active ? "page" : undefined} className={`${row} ${active ? current : quiet} rail:justify-center rail:px-0 rail:shadow-none`}>
      <OpsIcon name={item.icon} className={`h-5 w-5 ${active ? "text-chrome-accent" : ""}`} />
      <span className={`min-w-0 truncate ${tip}`}>{item.label}</span>
    </a>
  );
}

function useRail(): [boolean, (value: boolean) => void] {
  const [rail, setRailState] = useState(false);
  useEffect(() => setRailState(document.documentElement.dataset.rail === "1"), []);
  const setRail = useCallback((value: boolean) => {
    if (value) document.documentElement.dataset.rail = "1";
    else delete document.documentElement.dataset.rail;
    setRailState(value);
    writeFlag(RAIL_KEY, value);
  }, []);
  useEffect(() => {
    const toggle = () => setRail(document.documentElement.dataset.rail !== "1");
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "\\") {
        event.preventDefault();
        toggle();
      }
    };
    window.addEventListener(TOGGLE_OPS_RAIL, toggle);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(TOGGLE_OPS_RAIL, toggle);
      document.removeEventListener("keydown", onKey);
    };
  }, [setRail]);
  return [rail, setRail];
}

const initial = (value: string) => (value.trim()[0] ?? "?").toUpperCase();

function Sidebar({ data, path }: { data: OpsShellData; path: string }) {
  const [rail, setRail] = useRail();
  const [profile, setProfile] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!profile) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setProfile(false);
    };
    const onDown = (event: MouseEvent) => {
      if (!profileRef.current?.contains(event.target as Node)) setProfile(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [profile]);

  return (
    <div className="flex min-h-full flex-col gap-6 px-3 py-5 rail:px-2">
      <div className="flex items-center justify-between gap-2 px-1 rail:flex-col">
        <a href={data.live ? "/orgs" : "/ops-preview"} className="inline-flex min-h-11 items-center rounded-lg" aria-label="Nodwright home">
          <BrandMark railable />
        </a>
        <button type="button" onClick={() => setRail(!rail)} aria-pressed={rail} aria-label={rail ? "Expand sidebar" : "Collapse sidebar"} className="grid h-11 w-11 place-items-center rounded-xl text-chrome-muted hover:bg-chrome-soft hover:text-chrome-ink">
          <OpsIcon name="rail" />
        </button>
      </div>
      <nav aria-label="Workspace" className="flex flex-col gap-6">
        <ul className="flex flex-col gap-1">
          {opsPrimary().map((item) => (
            <li key={item.label}>
              <NavLink data={data} path={path} item={item} />
            </li>
          ))}
        </ul>
        <ul className="flex flex-col gap-1 border-t border-chrome-line pt-4">
          {opsUtility().map((item) => (
            <li key={item.label}>
              <NavLink data={data} path={path} item={item} />
            </li>
          ))}
        </ul>
      </nav>
      <div ref={profileRef} className="relative mt-auto">
        <button type="button" aria-expanded={profile} aria-haspopup="dialog" onClick={() => setProfile((open) => !open)} className={`${row} ${quiet} w-full rail:justify-center rail:px-0`}>
          <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-chrome-accent text-sm font-semibold text-chrome">{initial(data.user.name || data.orgName)}</span>
          <span className={`min-w-0 flex-1 truncate text-left ${tip}`}>
            <span className="block truncate text-chrome-ink">{data.user.name || "Profile"}</span>
            <span className="block truncate text-chrome-muted">{data.orgName}</span>
          </span>
        </button>
        {profile && (
          <div role="dialog" aria-label="Profile" className="motion-pop absolute bottom-full left-0 z-40 mb-2 w-64 rounded-2xl border border-line bg-surface p-3 text-ink shadow-[var(--shadow-raised)] rail:left-full rail:bottom-0 rail:mb-0 rail:ml-3">
            <p className="truncate px-2 font-medium">{data.user.name || "Signed in"}</p>
            <p className="truncate px-2 pb-2 text-sm text-muted">{data.user.email}</p>
            {data.live && <a className="flex min-h-11 items-center rounded-xl px-2 hover:bg-soft" href={`/orgs/${data.orgId}/settings`}>Settings & integrations</a>}
            <a className="flex min-h-11 items-center rounded-xl px-2 hover:bg-soft" href="/help">Help</a>
            <div className="px-1 py-2"><ThemeToggle /></div>
            {data.live ? <SignOutButton /> : <p className="px-2 text-sm text-muted">Sample preview. There is no session to end.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

function MoreSheet({ data, path, onClose }: { data: OpsShellData; path: string; onClose: () => void }) {
  const base = data.live ? `/orgs/${data.orgId}` : "/ops-preview";
  const closeRef = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "Tab" && sheet.current) {
        const focusable = [...sheet.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")];
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [onClose]);
  const items = [...opsPrimary(), ...opsUtility()];
  return (
    <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="More">
      <button type="button" aria-label="Close menu" tabIndex={-1} className="absolute inset-0 bg-ink/40" onClick={onClose} />
      <div ref={sheet} className="motion-sheet absolute inset-x-0 bottom-0 max-h-[88vh] overflow-y-auto rounded-t-3xl bg-paper px-5 pt-4 pb-8 text-ink">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-xl font-semibold">More</h2>
          <button ref={closeRef} type="button" onClick={onClose} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line px-4">
            <OpsIcon name="close" className="h-4 w-4" /> Close
          </button>
        </div>
        <ul className="flex flex-col gap-1">
          {items.map((item) => {
            const active = opsActive(path, base, item);
            return (
              <li key={item.label}>
                <a href={itemHref(data, item)} onClick={onClose} aria-current={active ? "page" : undefined} className={`flex min-h-11 items-center gap-3 rounded-xl px-3 ${active ? "bg-accent-soft font-medium" : "hover:bg-soft"}`}>
                  <OpsIcon name={item.icon} />
                  {item.label}
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

/** Sidebar, top bar, and phone tabs. Search and Ask dispatch events the shell listens for. */
export function OpsChrome({ data, path, banners, children }: { data: OpsShellData; path: string; banners: React.ReactNode; children: React.ReactNode }) {
  const base = data.live ? `/orgs/${data.orgId}` : "/ops-preview";
  const meta = opsPageMeta(path, base);
  const [sheet, setSheet] = useState(false);
  const close = useCallback(() => setSheet(false), []);
  useEffect(() => setSheet(false), [path]);
  const approvals = data.live ? `/orgs/${data.orgId}/approvals` : "#approvals";

  return (
    <>
    <a href="#main" className="sr-only z-50 rounded-full bg-accent px-5 py-3 font-medium text-on-accent focus:not-sr-only focus:fixed focus:top-3 focus:left-3">Skip to content</a>
    <div className="min-h-screen lg:grid lg:grid-cols-[var(--sidebar-w)_minmax(0,1fr)] lg:transition-[grid-template-columns] lg:duration-200">
      {/* The column stretches with the page so the dark ground never stops. The nav inside is the viewport pane. */}
      <div className="hidden border-r border-chrome-line bg-chrome text-chrome-ink lg:block">
        <aside className="sticky top-0 h-screen overflow-y-auto rail:overflow-visible">
          <Sidebar data={data} path={path} />
        </aside>
      </div>
      <div className="min-w-0">
        <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-line bg-paper/95 px-4 py-3 backdrop-blur-sm sm:px-6">
          <div className="min-w-0 flex-1">
            <p className="truncate text-lg font-semibold">{meta.title}</p>
            <p className="hidden truncate text-sm text-muted sm:block">{meta.description}</p>
          </div>
          <div className="flex items-center gap-1 sm:gap-2">
            <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_OPS_PALETTE))} aria-label="Search" aria-keyshortcuts="Control+K Meta+K" className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line bg-surface px-3 text-sm text-muted hover:text-ink">
              <OpsIcon name="search" />
              <span className="hidden md:inline" aria-hidden>Search</span>
            </button>
            <a href={approvals} className="relative grid h-11 w-11 place-items-center rounded-full border border-line bg-surface" aria-label={data.waiting > 0 ? `Approvals, ${data.waiting} waiting` : "Approvals"}>
              <OpsIcon name="approvals" />
              {data.waiting > 0 && <span className="absolute -top-1 -right-1 min-w-5 rounded-full bg-accent px-1 text-center text-xs font-semibold text-on-accent">{data.waiting}</span>}
            </a>
            <a href="/help" className="grid h-11 w-11 place-items-center rounded-full border border-line bg-surface" aria-label="Help">
              <OpsIcon name="help" />
            </a>
            {!data.isViewer && (
              <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_OPS_ASK))} aria-label="Ask Nodwright" className="inline-flex min-h-11 items-center gap-2 rounded-full border border-accent/40 bg-accent-soft px-3 text-sm font-medium text-accent">
                <OpsIcon name="ask" />
                <span className="hidden sm:inline" aria-hidden>Ask</span>
              </button>
            )}
          </div>
        </header>
        {sheet && <MoreSheet data={data} path={path} onClose={close} />}
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-6xl px-4 pt-6 pb-28 outline-none sm:px-6 lg:pb-16">
          {banners}
          {children}
        </main>
      </div>
      <nav aria-label="Primary" className="fixed inset-x-0 bottom-0 z-30 border-t border-chrome-line bg-chrome lg:hidden" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
        <ul className="mx-auto flex max-w-lg items-stretch justify-between px-2 py-1">
          {OPS_TABS.map((item) => {
            const active = opsActive(path, base, item);
            return (
              <li key={item.label} className="flex-1">
                <a href={itemHref(data, item)} aria-current={active ? "page" : undefined} className={`flex min-h-14 flex-col items-center justify-center gap-1 rounded-2xl text-xs ${active ? "font-semibold text-chrome-accent" : "text-chrome-muted"}`}>
                  <OpsIcon name={item.icon} />
                  {item.label}
                </a>
              </li>
            );
          })}
          <li className="flex-1">
            <button type="button" onClick={() => setSheet(true)} aria-expanded={sheet} className="flex min-h-14 w-full flex-col items-center justify-center gap-1 rounded-2xl text-xs text-chrome-muted">
              <OpsIcon name="more" />
              More
            </button>
          </li>
        </ul>
      </nav>
    </div>
    </>
  );
}
