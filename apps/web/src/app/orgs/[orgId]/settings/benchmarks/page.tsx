import { industryBenchmarks, listFeatureFlags } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Badge, Card, Empty, PageTitle } from "../../../../ui";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  first_response: "First reply sent",
  follow_up: "Follow-up sent",
  estimate_sent: "Estimate sent",
  estimate_accepted: "Estimate accepted",
  estimate_paid: "Estimate paid",
};

/**
 * Industry benchmarks — counts-only aggregates across at least five businesses
 * and twenty outcomes per cell, enforced again at read time. No tenant is ever
 * identifiable from this page.
 */
export default async function BenchmarksPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId } = await orgContext(orgId);
  const flags = await listFeatureFlags({ actorUserId: userId, orgId });

  if (!flags.benchmarks) {
    return (
      <div className="flex flex-col gap-6">
        <PageTitle sub="How your funnel compares to businesses like yours.">Benchmarks</PageTitle>
        <Card title="Benchmarks are off">
          <p className="text-sm text-muted">An owner or admin can turn on Industry benchmarks from Settings → Features.</p>
        </Card>
      </div>
    );
  }

  const view = await industryBenchmarks({ actorUserId: userId, orgId });
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

  return (
    <div className="flex flex-col gap-6">
      <PageTitle sub="Anonymous aggregates from businesses in your industry pack — never anyone's individual numbers. A cell only appears once at least five businesses and twenty outcomes sit behind it.">
        Benchmarks{view.packId ? ` — ${view.packId}` : ""}
      </PageTitle>

      <Card title="Your funnel vs. the pack">
        {view.cells.length === 0 ? (
          <Empty>
            {view.packId
              ? "No benchmark cells published yet. They appear after the weekly rollup finds enough participating businesses."
              : "Pick an industry pack in Lead Finder setup first — benchmarks are grouped by pack."}
          </Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-muted">
                  <th className="py-2 pr-4 font-medium">Step</th>
                  <th className="py-2 pr-4 font-medium">Pack average</th>
                  <th className="py-2 pr-4 font-medium">Yours</th>
                  <th className="py-2 font-medium">Behind the average</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {view.cells.map((c) => (
                  <tr key={c.kind}>
                    <td className="py-2 pr-4">{KIND_LABEL[c.kind] ?? c.kind}</td>
                    <td className="py-2 pr-4 font-semibold">{pct(c.conversion)}</td>
                    <td className="py-2 pr-4">
                      {c.yours ? (
                        <span className="font-semibold">{pct(c.yours.conversion)}{c.yours.n < 20 && <Badge tone="warn">early</Badge>}</span>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className="py-2 text-muted">
                      {c.tenants} businesses · {c.outcomes} outcomes
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <p className="text-xs text-muted">
        {view.updatedAt ? `Last updated ${new Date(view.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}.` : "Not yet computed."} Your
        numbers contribute only as anonymous counts, and only when enough businesses share a cell.
      </p>
    </div>
  );
}
