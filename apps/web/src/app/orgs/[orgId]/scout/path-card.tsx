import type { AcquisitionPath } from "@wos/core";
import { Badge, Card } from "../../../ui";

const TONE = { ready: "accent", needs_you: "warn", blocked: "muted", not_started: "muted" } as const;
const WORD = { ready: "Working", needs_you: "Needs you", blocked: "Blocked", not_started: "Not started" } as const;

/** Read-only: how the confirmed strategy connects to monitoring, research, next steps, approval-gated drafts and outcomes. */
export function PathCard({ path, orgId }: { path: AcquisitionPath; orgId: string }) {
  return (
    <section aria-labelledby="path-h" className="mb-6" data-testid="acquisition-path">
      <Card>
        <h2 id="path-h" className="text-lg font-semibold">Your acquisition path</h2>
        <p className="mt-1"><a className="inline-flex min-h-11 items-center font-medium underline" href={`/orgs/${orgId}/scout/plan`}>See and approve your acquisition plan</a></p>
        <p className="mt-1 text-base text-muted">From your plan to a finished job. Every message needs your approval and live sending is not available, so nothing here contacts anyone.</p>
        <ol className="mt-4 space-y-3">
          {path.stages.map((s) => (
            <li key={s.id} data-testid={`path-${s.id}`} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
              <span className="sm:w-40 sm:shrink-0"><Badge tone={TONE[s.state]}>{WORD[s.state]}</Badge></span>
              <span className="text-base"><a className="inline-flex min-h-11 items-center font-medium underline" href={s.href}>{s.label}</a>. <span className="text-muted">{s.detail}</span></span>
            </li>
          ))}
        </ol>
      </Card>
    </section>
  );
}
