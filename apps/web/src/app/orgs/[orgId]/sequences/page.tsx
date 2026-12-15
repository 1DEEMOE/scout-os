import { listEnrollments, listFeatureFlags, listSequenceTemplates } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Badge, Card, Empty, PageTitle } from "../../../ui";
import { EnrollForm, EnrollmentRow, NewSequence, SequenceToggle } from "./sequences-client";

export const dynamic = "force-dynamic";

/**
 * Follow-up sequences — the polite chase. Every text step waits for a person's
 * OK in Approvals; a reply or STOP ends the chase immediately.
 */
export default async function SequencesPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, isManager } = await orgContext(orgId);
  const flags = await listFeatureFlags({ actorUserId: userId, orgId });
  if (!flags.sequences) {
    return (
      <div className="flex flex-col gap-6">
        <PageTitle sub="A short, human-approved chase for every new lead.">Follow-up sequences</PageTitle>
        <Card title="Sequences are off">
          <p className="text-sm text-muted">An owner or admin can turn on Follow-up sequences from Settings → Features.</p>
        </Card>
      </div>
    );
  }
  const [templates, enrollments] = await Promise.all([listSequenceTemplates({ actorUserId: userId, orgId }), listEnrollments({ actorUserId: userId, orgId })]);

  return (
    <div className="flex flex-col gap-6">
      <PageTitle sub="Up to five steps over a few days. Text steps land in Approvals first — nothing goes out on its own, and a reply or STOP ends the sequence instantly.">
        Follow-up sequences
      </PageTitle>

      {isManager && (
        <Card title="New sequence">
          <NewSequence orgId={orgId} />
        </Card>
      )}

      <Card title={<span className="flex items-center gap-2">Sequences {templates.length > 0 && <Badge>{templates.length}</Badge>}</span>}>
        {templates.length === 0 ? (
          <Empty>No sequences yet. A good starter: thank-you text now, call task tomorrow, one last check-in in three days.</Empty>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {templates.map((t) => (
              <li key={t.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
                <span>
                  <strong>{t.name}</strong>{" "}
                  <Badge tone={t.active ? "accent" : "muted"}>{t.active ? "on" : "paused"}</Badge>
                  <span className="block text-muted">
                    {t.steps.map((s, i) => `${i + 1}. ${s.kind === "sms" ? "Text" : "Call task"}${s.delayMinutes ? ` +${Math.round(s.delayMinutes / 60)}h` : ""}`).join(" · ")}
                  </span>
                </span>
                {isManager && <SequenceToggle orgId={orgId} templateId={t.id} active={t.active} />}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {isManager && templates.some((t) => t.active) && (
        <Card title="Enroll someone">
          <EnrollForm orgId={orgId} templates={templates.filter((t) => t.active).map((t) => ({ id: t.id, name: t.name }))} />
        </Card>
      )}

      <Card title={<span className="flex items-center gap-2">People mid-sequence {enrollments.length > 0 && <Badge>{enrollments.length}</Badge>}</span>}>
        {enrollments.length === 0 ? (
          <Empty>Nobody is mid-sequence yet. Enroll someone above and the first step will wait in Approvals.</Empty>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {enrollments.map((e) => (
              <EnrollmentRow key={e.id} orgId={orgId} enrollment={e} isManager={isManager} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
