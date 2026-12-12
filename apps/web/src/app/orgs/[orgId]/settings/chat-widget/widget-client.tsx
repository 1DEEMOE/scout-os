"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls } from "../../../../ui";

/** Enable toggle + greeting for the embedded chat box. */
export function ChatWidgetSettings({ orgId, initial }: { orgId: string; initial: { enabled: boolean; greeting: string } }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [greeting, setGreeting] = useState(initial.greeting);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await trpc.chatWidget.saveConfig.mutate({ orgId, enabled, greeting: greeting.trim() || undefined });
      setSaved(true);
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-center gap-3 text-base">
        <input type="checkbox" className="h-5 w-5 accent-[var(--color-accent)]" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        Chat widget is on
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted">Greeting shown above the box (optional)</span>
        <input className={inputCls} value={greeting} onChange={(e) => setGreeting(e.target.value)} maxLength={200} placeholder="Text us — a person replies within the hour." />
      </label>
      <div>
        <button type="button" disabled={busy} className={buttonCls} onClick={() => void save()}>
          Save
        </button>
      </div>
      {saved && <p className="text-sm text-muted">Saved.</p>}
      <ErrorText message={error} />
    </div>
  );
}

/**
 * Builds the one-line embed snippet. The widget uses the same link token as
 * the booking page; the token is only ever shown at creation/rotation, so the
 * owner pastes it here — it never leaves the browser (pure client-side string
 * assembly, no request is made).
 */
export function SnippetBuilder() {
  const [token, setToken] = useState("");
  const [copied, setCopied] = useState(false);
  const clean = token.trim();
  const valid = /^[A-Za-z0-9_-]{16,128}$/.test(clean);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const snippet = valid ? `<script src="${origin}/widget/${clean}.js" async></script>` : "";

  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-muted">
        Paste the token from your booking link (the part after <code>/book/</code>, saved when the link was created or last rotated). It stays in this
        browser tab — nothing is sent anywhere.
      </p>
      <input className={inputCls} value={token} onChange={(e) => { setToken(e.target.value); setCopied(false); }} placeholder="Booking link token" aria-label="Booking link token" />
      {valid && (
        <>
          <pre className="overflow-x-auto rounded-md border border-line bg-soft p-3 text-xs break-all whitespace-pre-wrap">{snippet}</pre>
          <div>
            <button
              type="button"
              className={buttonCls}
              onClick={() => {
                void navigator.clipboard.writeText(snippet);
                setCopied(true);
              }}
            >
              {copied ? "Copied" : "Copy snippet"}
            </button>
          </div>
          <p className="text-xs text-muted">Paste it just before the closing &lt;/body&gt; tag of your site. Lost the token? Rotate the link on the Front desk page and the old link stops working.</p>
        </>
      )}
    </div>
  );
}
