/** Fixed-height placeholders so the page does not jump when the list arrives. */
export default function Loading() {
  return (
    <div role="status" aria-label="Loading businesses found">
      <div className="mb-3 h-9 w-72 rounded bg-soft" />
      <div className="mb-6 h-11 w-full rounded bg-soft" />
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-5">{Array.from({ length: 5 }, (_, k) => <div key={k} className="h-11 rounded-md bg-soft" />)}</div>
      <ul className="divide-y divide-hairline rounded-[var(--radius-card)] border border-line">{Array.from({ length: 6 }, (_, k) => <li key={k} className="h-[6.5rem] px-4 py-3"><div className="h-5 w-48 rounded bg-soft" /><div className="mt-2 h-4 w-64 rounded bg-soft" /></li>)}</ul>
      <span className="sr-only">Loading businesses found</span>
    </div>
  );
}
