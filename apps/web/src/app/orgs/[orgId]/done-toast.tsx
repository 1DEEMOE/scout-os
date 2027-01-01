"use client";
import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";

/** Fired by an action that finished, so feedback survives the refresh that removes the button. */
export const DONE_EVENT = "nodwright:done";
export function announceDone(message: string) {
  window.dispatchEvent(new CustomEvent(DONE_EVENT, { detail: message }));
}

/**
 * A short, gentle confirmation after something is approved or decided. It says what happened in words,
 * stays for a few seconds, and is announced politely to screen readers. The check pops under 200ms;
 * with reduced motion it simply appears.
 */
export function DoneToast() {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      setMessage(String((e as CustomEvent).detail ?? "Done"));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setMessage(null), 4000);
    };
    window.addEventListener(DONE_EVENT, on);
    return () => { window.removeEventListener(DONE_EVENT, on); if (timer.current) clearTimeout(timer.current); };
  }, []);
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4 lg:bottom-8">
      {message && (
        <p className="motion-pop pointer-events-auto flex items-center gap-2 rounded-full border border-accent/40 bg-surface px-4 py-2 text-base text-ink shadow-[var(--shadow-overlay)]">
          <span aria-hidden className="motion-done inline-flex size-6 items-center justify-center rounded-full bg-accent text-on-accent"><Icon name="check" className="h-4 w-4" /></span>
          {message}
        </p>
      )}
    </div>
  );
}
