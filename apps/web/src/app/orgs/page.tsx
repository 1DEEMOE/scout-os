import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { listMyOrgs, listPacks } from "@wos/core";
import { getSessionUser } from "@/server/auth";
import { BRAND } from "@/brand";
import { CreateOrgForm } from "./create-org-form";
import { QuickSetupForm } from "./quick-setup-form";
import { POPULAR_PACKS } from "./[orgId]/welcome/progress";
import { SignOutButton } from "../sign-out-button";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your workspaces" };

export default async function OrgsPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const user = await getSessionUser(await headers());
  if (!user) redirect("/sign-in");
  const orgs = await listMyOrgs({ actorUserId: user.id });
  const firstName = user.name.trim().split(/\s+/)[0] ?? "";
  const firstRun = orgs.length === 0;
  const safe = next && next.startsWith("/") && !next.startsWith("//") ? next : undefined;
  return (
    <div className="flex flex-col gap-8">
      <section>
        <div className="mb-4 flex items-center justify-between gap-4">
          <h1 className="text-display font-semibold">
            {firstRun ? `Welcome to ${BRAND.name}${firstName ? `, ${firstName}` : ""}` : "Your workspaces"}
          </h1>
          <SignOutButton />
        </div>
        {firstRun ? (
          <p className="text-muted">
            You&apos;re not in any workspace yet. Tell us about your business and you&apos;ll be on your Today page in under a
            minute. If someone invited you to their team, open the link in their invitation instead.
          </p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line">
            {orgs.map((o) => (
              <li key={o.orgId}>
                <a href={`/orgs/${o.orgId}`} className="flex items-center justify-between px-4 py-3 hover:bg-line/40">
                  <span className="font-medium">{o.name}</span>
                  <span className="text-xs uppercase tracking-wide text-muted">{o.role}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
      {firstRun && !safe ? (
        <QuickSetupForm
          popular={[...POPULAR_PACKS]}
          packs={listPacks().map((p) => ({ id: p.id, label: p.label, summary: p.summary, weather: p.signals.includes("weather") }))}
        />
      ) : (
        <CreateOrgForm firstRun={firstRun} next={safe} />
      )}
    </div>
  );
}
