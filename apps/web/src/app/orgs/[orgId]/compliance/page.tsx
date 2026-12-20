import { flagOn, FLAGS, listReceipts } from "@wos/core";
import { notFound } from "next/navigation";
import { orgContext } from "@/server/org-context";
import { Card, Empty, PageTitle } from "../../../ui";

export const metadata = { title: "Outbound receipts" };
export const dynamic = "force-dynamic";

export default async function CompliancePage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  if (!flagOn(FLAGS.complianceReceipt)) notFound();
  const { userId, isManager } = await orgContext(orgId);
  if (!isManager) notFound();
  const rows = await listReceipts({ actorUserId: userId, orgId });
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub="Every outbound text, email, or call attempt stores consent, quiet hours, opt-out, the template, and the sender. A failed check is not sent. Calls are not placed.">
        Outbound receipts
      </PageTitle>
      <p className="text-sm">
        <a className="underline" href={`/orgs/${orgId}/compliance/export?format=csv`}>Download CSV</a>
        {" · "}
        <a className="underline" href={`/orgs/${orgId}/compliance/export?format=html`}>Download HTML</a>
      </p>
      {rows.length === 0 ? (
        <Empty>No outbound attempts have been checked yet.</Empty>
      ) : (
        <Card title={`${rows.length} receipt${rows.length === 1 ? "" : "s"}`}>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-muted">
                <tr className="border-b border-line">
                  <th className="py-2 pr-3 font-normal">When</th>
                  <th className="py-2 pr-3 font-normal">Channel</th>
                  <th className="py-2 pr-3 font-normal">Outcome</th>
                  <th className="py-2 pr-3 font-normal">Consent</th>
                  <th className="py-2 pr-3 font-normal">Quiet hours</th>
                  <th className="py-2 pr-3 font-normal">Opt-out</th>
                  <th className="py-2 pr-3 font-normal">Template</th>
                  <th className="py-2 font-normal">Sender</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b border-line">
                    <td className="py-2 pr-3">{r.at.slice(0, 16).replace("T", " ")}</td>
                    <td className="py-2 pr-3">{r.channel}</td>
                    <td className="py-2 pr-3">{r.outcome}{r.reason ? ` (${r.reason})` : ""}</td>
                    <td className="py-2 pr-3">{r.consentSource ?? "none"}{r.consentAt ? ` · ${r.consentAt.slice(0, 10)}` : ""}</td>
                    <td className="py-2 pr-3">{r.quiet}</td>
                    <td className="py-2 pr-3">{r.optedOut ? "yes" : "no"}</td>
                    <td className="py-2 pr-3">{r.templateId}</td>
                    <td className="py-2">{r.senderId}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
