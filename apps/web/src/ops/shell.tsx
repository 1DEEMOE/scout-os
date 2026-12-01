"use client";
import { usePathname } from "next/navigation";
import { OpsAssistant } from "./assistant";
import { OpsChrome } from "./chrome";
import { OpsPalette } from "./palette";
import type { OpsShellData } from "./nav";

/** Operations shell. Drop in place of the chat-first shell when the flag is on. */
export function OpsShell({ data, banners, children }: { data: OpsShellData; banners?: React.ReactNode; children: React.ReactNode }) {
  const path = usePathname() || (data.live ? `/orgs/${data.orgId}` : "/ops-preview");
  return (
    <>
      <OpsChrome data={data} path={path} banners={banners ?? null}>
        {children}
      </OpsChrome>
      <OpsPalette data={data} />
      <OpsAssistant data={data} path={path} />
    </>
  );
}
