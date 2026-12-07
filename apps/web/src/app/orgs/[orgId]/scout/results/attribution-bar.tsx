import { money, usdToCents } from "../../../../ui";
/**
 * Where net collected money sits among the three attribution classes, as widths of a bar.
 * It repeats numbers already listed beside it as text; the text is the accessible data alternative.
 * Widths are proportions of the same three recorded figures. No new financial value is created.
 */
export function AttributionBar({ parts }: { parts: { label: string; usd: number; cls: string }[] }) {
  const total = parts.reduce((n, p) => n + p.usd, 0);
  if (total <= 0) return null;
  const label = `Net collected by attribution: ${parts.map((p) => `${p.label} ${money(usdToCents(p.usd))}`).join("; ")}`;
  return (
    <div role="img" aria-label={label} className="mt-3 flex h-3 overflow-hidden rounded-full border border-line">
      {parts.filter((p) => p.usd > 0).map((p) => <span key={p.label} className={p.cls} style={{ width: `${(p.usd / total) * 100}%` }} />)}
    </div>
  );
}
