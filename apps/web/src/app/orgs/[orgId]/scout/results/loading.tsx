/** Reserves the space of the real page. It shows no progress and no numbers, because none exist yet. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading Results">
      <div className="mb-10"><div className="h-9 w-32 rounded bg-line/60" /><div className="mt-3 h-5 w-full max-w-[65ch] rounded bg-line/40" /></div>
      <div className="mb-6 h-40 rounded-[var(--radius-card)] border border-line bg-surface" />
      <div className="mb-6 h-48 rounded-[var(--radius-card)] border border-line bg-surface" />
      <div className="grid gap-4 lg:grid-cols-2"><div className="h-64 rounded-[var(--radius-card)] border border-line bg-surface" /><div className="h-64 rounded-[var(--radius-card)] border border-line bg-surface" /></div>
    </div>
  );
}
