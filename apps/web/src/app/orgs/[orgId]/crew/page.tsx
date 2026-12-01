import type { Metadata } from "next";
import { batch3Enabled, listCrewToday } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Empty, PageTitle } from "../../../ui";
import { Batch3Off } from "../batch3-off";
import { CrewBoard } from "./board";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ orgId: string }> }): Promise<Metadata> {
  const { orgId } = await params;
  return { manifest: `/orgs/${orgId}/crew/manifest.webmanifest` };
}

export default async function CrewPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  if (!batch3Enabled("crew")) {
    return <Batch3Off title="Crew" flag="WOS_FLAG_CREW_PWA" detail="Today's jobs for a technician: navigation, checklist, photos, signature, and status. Works offline." />;
  }
  const { userId } = await orgContext(orgId);
  const jobs = await listCrewToday({ actorUserId: userId, orgId });
  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-6 pb-16">
      <PageTitle sub="Install this screen on a phone. Photos stay on the device. The shop stores the hash.">Today</PageTitle>
      {jobs.length === 0 ? <Empty>Nothing is scheduled for you today.</Empty> : <CrewBoard orgId={orgId} initial={jobs} />}
    </div>
  );
}
