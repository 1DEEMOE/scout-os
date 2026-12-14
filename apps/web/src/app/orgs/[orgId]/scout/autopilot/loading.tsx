/** Reserves the space of the real page so nothing jumps when it arrives. It shows no progress, because there is none to show. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading Autopilot">
      <div className="mb-10"><div className="h-9 w-40 rounded bg-line/60" /><div className="mt-3 h-5 w-full max-w-[65ch] rounded bg-line/40" /></div>
      <div className="mb-6 h-56 rounded-[var(--radius-card)] border border-line bg-surface" />
      <div className="grid gap-4"><div className="h-96 rounded-[var(--radius-card)] border border-line bg-surface" /><div className="h-64 rounded-[var(--radius-card)] border border-line bg-surface" /></div>
    </div>
  );
}
