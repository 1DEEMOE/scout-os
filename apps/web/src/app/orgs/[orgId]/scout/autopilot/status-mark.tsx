import type { StatusKind } from "./status";

/** Status is words first. The shape repeats the meaning for people who cannot tell colours apart; it is hidden from screen readers because the label already says it. */
const KIND: Record<StatusKind, { mark: string; cls: string }> = {
  off: { mark: "○", cls: "text-muted" },
  ready: { mark: "●", cls: "text-accent" },
  unavailable: { mark: "◐", cls: "text-warn" },
  awaiting: { mark: "◐", cls: "text-warn" },
  test: { mark: "◇", cls: "text-warn" },
  paused: { mark: "‖", cls: "text-muted" },
};

export function StatusMark({ kind, children }: { kind: StatusKind; children: React.ReactNode }) {
  const k = KIND[kind];
  return <span className={`inline-flex items-center gap-1.5 font-medium ${k.cls}`}><span aria-hidden className="text-base leading-none">{k.mark}</span>{children}</span>;
}
