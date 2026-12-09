"use client";
import { useEffect, useState } from "react";

type Item = { href: string; label: string; detail: string };

/**
 * The post-setup checklist on Today. Setup itself is one screen; everything
 * optional (customers, teammates, email) lives here instead of blocking it.
 * Shown right after setup and kept until dismissed (per browser, per workspace).
 */
export function GettingStarted({ orgId, justSetUp, emailAvailable, aiOff = false }: { orgId: string; justSetUp: boolean; emailAvailable: boolean; aiOff?: boolean }) {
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
    { href: `/orgs/${orgId}/sales/new?customer=1`, label: "Add your first customer", detail: "So Nodwright can follow up for you." },
    { href: `/orgs/${orgId}/settings#team`, label: "Invite a teammate", detail: "You get a link to send them yourself." },
    ...(emailAvailable ? [{ href: `/orgs/${orgId}/settings#connections`, label: "Connect your email", detail: "Read-only until you say otherwise." }] : []),
  ];

  return (
    <section aria-label="Getting started" className="motion-rise mb-6 rounded-[var(--radius-card)] border border-accent/40 bg-accent-soft px-5 py-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          {aiOff ? (
            <>
              <h2 className="font-semibold">You&apos;re set up. Your next step: add your first customer.</h2>
            </>
          ) : (
            <>
              <h2 className="font-semibold">You&apos;re set up. Your next step: ask Nodwright for something.</h2>
              <p className="mt-1 text-muted">Type a request below, or tap a suggestion. Nothing goes out to customers without your OK.</p>
            </>
          )}
        </div>
        <button
          type="button"
          className="inline-flex min-h-11 shrink-0 items-center text-base text-accent underline underline-offset-4"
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
      </div>
      <p className="mt-4 text-sm font-medium text-muted">{aiOff ? "Next:" : "When you have a minute (all optional):"}</p>
      <ul className="mt-2 flex flex-col gap-2">
        {items.map((i) => (
          <li key={i.href}>
            <a href={i.href} className="inline-flex min-h-11 flex-col justify-center text-base">
              <span className="text-accent underline underline-offset-4">{i.label}</span>
              <span className="hidden text-sm text-muted sm:inline">{i.detail}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
