"use client";
import { usePathname } from "next/navigation";

/** Shown inside the workspace shell when a page does not exist or the person's role does not include it. It does not say which, and nothing was changed. */
export default function OrgNotFound() {
  const orgId = usePathname()?.match(/^\/orgs\/([^/]+)/)?.[1];
  const home = orgId ? `/orgs/${orgId}` : "/orgs";
  return (
    <main className="mx-auto flex max-w-lg flex-col gap-4 py-16">
      <h1 className="text-display font-semibold">This page isn&apos;t available to you</h1>
      <p>It may not exist, or your role in this workspace may not include it. Nothing was changed. An owner can change roles in Settings.</p>
      <div className="flex flex-wrap gap-3">
        <a href={home} className="accent-fill inline-flex min-h-11 items-center rounded-full bg-accent px-5 text-on-accent">{orgId ? "Back to Command Center" : "All workspaces"}</a>
        <a href="/orgs" className="inline-flex min-h-11 items-center rounded-full border border-line px-5">All workspaces</a>
      </div>
    </main>
  );
}
