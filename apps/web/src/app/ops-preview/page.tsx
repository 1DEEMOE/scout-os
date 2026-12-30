import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { opsCenterEnabled } from "@/ops/flag";
import { OpsBoard } from "@/ops/board";
import { CustomerRequest, type CustomerKind } from "@/ops/customer";
import { emptySampleSnapshot, errorSampleSnapshot, sampleSnapshot } from "@/ops/sample";
import { OpsShell } from "@/ops/shell";
import type { OpsShellData } from "@/ops/nav";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sample overview", robots: { index: false, follow: false } };

const SAMPLE_SHELL: OpsShellData = {
  orgId: "sample",
  orgName: "Sample Glass Co",
  role: "owner",
  isManager: true,
  isViewer: false,
  waiting: 2,
  orgs: [{ orgId: "sample", name: "Sample Glass Co", role: "owner" }],
  user: { name: "Sample Owner", email: "owner@sample.invalid" },
  isPlatformAdmin: false,
  live: false,
};

const KINDS = new Set<CustomerKind>(["booking", "estimate", "claim", "review", "message"]);

/** Labeled sample of the command center. 404 while the flag is off. No workspace is read. */
export default async function OpsPreviewPage({ searchParams }: { searchParams: Promise<{ state?: string; view?: string; kind?: string }> }) {
  if (!opsCenterEnabled()) notFound();
  const query = await searchParams;
  if (query.view === "customer") {
    const kind = KINDS.has(query.kind as CustomerKind) ? (query.kind as CustomerKind) : "estimate";
    return (
      <CustomerRequest kind={kind} business="Sample Glass Co" sample>
        <p className="rounded-xl border border-dashed border-line p-4 text-base text-muted">Sample form. There is nothing to submit.</p>
      </CustomerRequest>
    );
  }
  const snapshot = query.state === "empty" ? emptySampleSnapshot() : query.state === "error" ? errorSampleSnapshot() : sampleSnapshot();
  return (
    <OpsShell data={{ ...SAMPLE_SHELL, waiting: query.state === "empty" || query.state === "error" ? 0 : 2 }}>
      <OpsBoard snapshot={snapshot} />
    </OpsShell>
  );
}
