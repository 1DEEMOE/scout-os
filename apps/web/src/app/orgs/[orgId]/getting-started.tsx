"use client";
import { useEffect, useState } from "react";
import type { GettingStartedDone } from "./getting-started-progress";

type Item = { key: keyof GettingStartedDone; href: string; label: string; detail: string };

/**
 * The post-setup checklist on Today. Setup itself is one screen; everything
 * optional (customers, teammates, email) lives here instead of blocking it.
 * Each item ticks itself off from what the workspace really has, the heading
 * always names the next undone step, and a finished list says so. Shown right
 * after setup and kept until hidden (per browser, per workspace).
 */
export function GettingStarted({
  orgId,
  justSetUp,
  emailAvailable,
  aiOff = false,
  done,
}: {
  orgId: string;
  justSetUp: boolean;
  emailAvailable: boolean;
  aiOff?: boolean;
  done: GettingStartedDone;
}) {
  const key = `nodwright:getting-started:${orgId}`;
  const [open, setOpen] = useState(justSetUp);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(key);
      if (justSetUp && saved !== "dismissed") window.localStorage.setItem(key, "open");
      setOpen(saved === "dismissed" ? false : justSetUp || saved === "open");
    } catch {
      // Private mode or storage off: show it only on the visit right after setup.
    }
  }, [key, justSetUp]);

  if (!open) return null;

  const items: Item[] = [
    { key: "customer", href: `/orgs/${orgId}/sales/contacts/new${done.customer ? "" : "?first=1"}`, label: "Add your first customer", detail: "So Nodwright can follow up for you." },
    { key: "teammate", href: `/orgs/${orgId}/settings#team`, label: "Invite a teammate", detail: "You get a link to send them yourself." },
    ...(emailAvailable ? [{ key: "email" as const, href: `/orgs/${orgId}/settings#connections`, label: "Connect your email", detail: "Read-only until you say otherwise." }] : []),
  ];
  if (done.search !== undefined) items.splice(1, 0, { key: "search", href: `/orgs/${orgId}/scout/start`, label: "Find customers looking for your services", detail: "Search, review the evidence, and save the ones worth a call." });
  const next = items.find((i) => !done[i.key]);
  const allDone = !next;

  let heading: string;
  let sub: string | null = null;
  if (allDone) {
    heading = "You're all set.";
    sub = aiOff ? "Everything on the list is done." : "Everything on the list is done. Ask Nodwright for something below whenever you like.";
  } else if (!aiOff && !done.customer) {
    heading = "You're set up. Your next step: ask Nodwright for something.";
    sub = "Type a request below, or tap a suggestion. Nothing goes out to customers without your OK.";
  } else {
    heading = done.customer ? `Nice, your first customer is in. Next: ${next.label.charAt(0).toLowerCase()}${next.label.slice(1)}.` : "You're set up. Your next step: add your first customer.";
    if (!aiOff) sub = "Type a request below, or tap a suggestion. Nothing goes out to customers without your OK.";
  }

  const hide = (cls: string) => (
    <button
      type="button"
      className={`inline-flex min-h-11 shrink-0 items-center text-base text-accent underline underline-offset-4 ${cls}`}
      onClick={() => {
        try {
          window.localStorage.setItem(key, "dismissed");
        } catch {
          // Nothing to remember it in; hiding for now is enough.
        }
        setOpen(false);
      }}
    >
      Hide
    </button>
  );
  // On a phone the next step keeps a full row (with Hide beside it, so the heading gets the full width);
  // the other steps stay listed as smaller links, so the ask box still fits on the first screen.
  const lead = next ?? items[0]!;

  return (
    <section aria-label="Getting started" className="motion-rise mb-4 rounded-[var(--radius-card)] border border-accent/40 bg-accent-soft px-5 py-3 sm:mb-6 sm:py-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-semibold">{heading}</h2>
          {sub && <p className="mt-1 hidden text-muted sm:block">{sub}</p>}
        </div>
        {hide("max-sm:hidden")}
      </div>
      <ul className="mt-2 flex flex-wrap items-center gap-x-4 sm:mt-3 sm:flex-col sm:flex-nowrap sm:items-stretch sm:gap-1" aria-label="Checklist">
          {items.map((i) => {
            const isDone = done[i.key];
            const compact = i !== lead;
            return (
              <li key={i.key} data-done={isDone ? "true" : "false"} className={compact ? "" : "flex w-full items-center justify-between gap-3"}>
                <a href={i.href} className={`inline-flex flex-col justify-center text-base ${compact ? "min-h-6 max-sm:text-sm sm:min-h-11" : "min-h-11"}`}>
                  <span className="flex items-center gap-2">
                    <span aria-hidden className={isDone ? "text-accent" : "text-muted"}>{isDone ? "✓" : "○"}</span>
                    <span className={isDone ? "text-ink" : "text-accent underline underline-offset-4"}>{i.label}</span>
                    {isDone && <span className="text-sm text-muted">· Done</span>}
                  </span>
                  {!isDone && <span className="hidden pl-6 text-sm text-muted sm:inline">{i.detail}</span>}
                </a>
                {!compact && hide("sm:hidden")}
              </li>
            );
          })}
      </ul>
    </section>
  );
}
