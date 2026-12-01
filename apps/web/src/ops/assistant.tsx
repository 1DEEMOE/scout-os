"use client";
import { useEffect, useRef, useState } from "react";
import { Composer } from "../app/orgs/[orgId]/composer";
import { OpsIcon } from "./icons";
import { OPEN_OPS_ASK } from "./chrome";
import { opsPageMeta, type OpsShellData } from "./nav";

function suggestionsFor(path: string): string[] {
  if (path.includes("/inbox")) return ["Which conversations still need a draft?", "What came in that nobody answered?"];
  if (path.includes("/dispatch") || path.includes("/jobs")) return ["Which jobs have no crew today?", "What is at risk on the board?"];
  if (path.includes("/finance")) return ["Which invoices are overdue?", "What is still outstanding?"];
  if (path.includes("/sales")) return ["Which deals have gone quiet?"];
  return ["What needs me right now?", "What is on the schedule today?", "What did you finish since yesterday?"];
}

/** Ask Nodwright in context. The existing composer starts the thread. The preview cannot. */
export function OpsAssistant({ data, path }: { data: OpsShellData; path: string }) {
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const base = data.live ? `/orgs/${data.orgId}` : "/ops-preview";
  const meta = opsPageMeta(path, base);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_OPS_ASK, onOpen);
    return () => window.removeEventListener(OPEN_OPS_ASK, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Ask Nodwright">
      <button type="button" aria-label="Close Ask Nodwright" className="absolute inset-0 bg-ink/40" onClick={() => setOpen(false)} />
      <div className="motion-drawer relative flex h-full w-full max-w-md flex-col gap-4 border-l border-line bg-paper p-5 text-ink shadow-[var(--shadow-raised)]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-accent">Nodwright</p>
            <h2 className="text-xl font-semibold">How can I help with {meta.title}?</h2>
            <p className="mt-1 text-sm text-muted">Sending, paying, and deleting still wait for your OK. This is the same composer as chat.</p>
          </div>
          <button ref={closeRef} type="button" onClick={() => setOpen(false)} className="grid h-11 w-11 place-items-center rounded-full border border-line" aria-label="Close">
            <OpsIcon name="close" />
          </button>
        </div>
        {data.live && !data.isViewer ? (
          <Composer orgId={data.orgId} suggestions={suggestionsFor(path)} />
        ) : (
          <p className="rounded-xl border border-line bg-surface p-4 text-base">
            {data.live ? "You have view-only access, so you can read but not ask Nodwright to act." : "This is the sample preview. It can't start a conversation."}
          </p>
        )}
      </div>
    </div>
  );
}
