"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../ui";

export function InviteForm({ orgId, canGrantOwner, emailConfigured = false }: { orgId: string; canGrantOwner: boolean; emailConfigured?: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [acceptUrl, setAcceptUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(form: FormData) {
    setBusy(true);
    setError(null);
    setDone(null);
    setAcceptUrl(null);
    setCopied(false);
    const email = String(form.get("email") ?? "");
    try {
      const r = await trpc.org.invite.mutate({ orgId, email, role: String(form.get("role") ?? "member") });
      if (r.kind === "member") {
        setDone(`${email} added.`);
      } else {
        setDone(
          r.emailDelivery === "sent"
            ? `Invitation emailed to ${email}.`
            : r.emailDelivery === "not_configured"
              ? `Invitation created for ${email}. Email isn't set up on this server, so nothing was sent: share this link with them.`
              : `Invitation created for ${email}, but the email could not be sent. Share this link with them directly.`,
        );
        setAcceptUrl(r.acceptUrl);
      }
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form action={onSubmit} className="flex flex-col gap-3 rounded-md border border-line p-4">
      <h2 className="font-semibold">Invite someone</h2>
      <p className="text-sm text-muted">
        If they already have an account they&apos;re added right away. Otherwise you get a sign-up link that works for 7 days
        {emailConfigured ? ", and we email it to them too." : " to send them yourself (by text or email)."}
      </p>
      <div className="flex flex-col gap-3 sm:flex-row">
        <label className="flex flex-1 flex-col gap-1 text-sm">
          Their email
          <input name="email" type="email" required placeholder="e.g. name@company.com" autoComplete="off" className={inputCls} />
        </label>
        <label className="flex flex-col gap-1 text-sm sm:w-40">
          Role
        <select name="role" defaultValue="member" className={inputCls}>
          {canGrantOwner && <option value="owner">Owner</option>}
          <option value="admin">Admin</option>
          <option value="member">Member</option>
          <option value="viewer">Viewer</option>
        </select>
        </label>
      </div>
      <ErrorText message={error} />
      {done && <p className="text-sm text-accent">{done}</p>}
      {acceptUrl && (
        <div className="flex flex-col gap-2 rounded border border-line bg-line/20 p-3 text-xs">
          <span className="break-all font-mono">{acceptUrl}</span>
          <button
            type="button"
            className={`${quietButtonCls} self-start`}
            onClick={() => void navigator.clipboard.writeText(acceptUrl).then(() => setCopied(true))}
          >
            {copied ? "Copied" : "Copy invite link"}
          </button>
        </div>
      )}
      <button disabled={busy} className={`${buttonCls} self-start`}>{busy ? "Working…" : "Invite"}</button>
    </form>
  );
}
