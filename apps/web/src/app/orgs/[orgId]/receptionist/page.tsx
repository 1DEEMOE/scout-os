import { batch3Enabled, listOpenReceptionSlots } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Card, PageTitle } from "../../../ui";
import { Batch3Off } from "../batch3-off";
import { ReceptionistConsole } from "./console";

export const dynamic = "force-dynamic";

export default async function ReceptionistPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  if (!batch3Enabled("receptionist")) {
    return <Batch3Off title="Receptionist" flag="WOS_FLAG_AI_RECEPTIONIST" detail="Answers a call or text, takes the job details, and holds an open slot. Sandbox only." />;
  }
  const { userId, isManager } = await orgContext(orgId);
  const slots = await listOpenReceptionSlots({ actorUserId: userId, orgId });
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub="Intake for name, vehicle or job, address, and insurance. A person takes over when the caller asks, and nothing is texted or spoken to them.">
        Receptionist
      </PageTitle>
      <Card title="Open slots">
        {slots.length === 0 ? <p className="text-base text-muted">No open times yet.</p> : (
          <ul className="flex flex-col gap-2">
            {slots.map((slot) => <li key={slot.id} className="text-base">{slot.label}</li>)}
          </ul>
        )}
      </Card>
      <ReceptionistConsole orgId={orgId} canPublish={isManager} />
    </div>
  );
}
