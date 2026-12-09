"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Badge, inputCls } from "../../../ui";
import { Avatar, ListShell } from "../../../ops-ui";

export type DirectoryContact = {
  id: string;
  href: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  openDealCount: number;
  grade: "hot" | "warm" | "cold";
  score: number;
};

/** Searchable customer list. Filters what is already loaded; it never calls out and never invents a field. */
export function ContactDirectory({ contacts }: { contacts: DirectoryContact[] }) {
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return contacts;
    return contacts.filter((c) => [c.name, c.email, c.phone, c.company].some((v) => v?.toLowerCase().includes(needle)));
  }, [q, contacts]);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="sr-only" htmlFor="contact-search">Search customers by name, email, phone or company</label>
        <input id="contact-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, email, phone or company" className={`${inputCls} max-w-md`} />
        <p className="text-base text-muted" role="status">{q.trim() ? `${shown.length} of ${contacts.length}` : `${contacts.length} ${contacts.length === 1 ? "customer" : "customers"}`}</p>
      </div>
      {shown.length === 0 ? (
        <p className="rounded-[var(--radius-card)] border border-dashed border-line px-6 py-8 text-base text-muted">No customer matches “{q}”. Search looks at name, email, phone and company.</p>
      ) : (
        <ListShell label="Customers">
          {shown.map((c) => {
            const title = c.name || c.email || "Unnamed";
            return (
              <li key={c.id}>
                <Link href={c.href} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 transition-colors hover:bg-soft focus-visible:bg-soft">
                  <Avatar name={title} />
                  <span className="min-w-0 flex-1 basis-40">
                    <span className="block truncate text-base font-medium">{title}</span>
                    <span className="block truncate text-sm text-muted">{[c.company, c.email, c.phone].filter(Boolean).join(" · ") || "No contact details yet"}</span>
                  </span>
                  <span className="flex shrink-0 basis-full flex-wrap items-center gap-2 pl-14 sm:basis-auto sm:justify-end sm:pl-0">
                    {c.openDealCount > 0 && <Badge tone="accent">{c.openDealCount} open {c.openDealCount === 1 ? "deal" : "deals"}</Badge>}
                    <Badge tone={c.grade === "hot" ? "accent" : c.grade === "warm" ? "warn" : "muted"}>{c.grade} · {c.score}</Badge>
                  </span>
                </Link>
              </li>
            );
          })}
        </ListShell>
      )}
    </div>
  );
}
