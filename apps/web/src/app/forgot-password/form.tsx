"use client";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { friendlyAuthError } from "@/lib/auth-messages";
import { buttonCls, ErrorText, inputCls } from "../ui";

export function ForgotPasswordForm({ emailConfigured, supportEmail = null }: { emailConfigured: boolean; supportEmail?: string | null }) {
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(form: FormData) {
    setBusy(true);
    setError(null);
    const email = String(form.get("email") ?? "").trim();
    // The server answers the same way whether or not the email has an account,
    // so this page can't be used to probe for registered addresses.
    const res = await authClient.requestPasswordReset({ email, redirectTo: "/reset-password" });
    setBusy(false);
    if (res.error) {
      setError(friendlyAuthError(res.error, "reset"));
      return;
    }
    setSentTo(email);
  }

  // No mailer: a reset link can't reach anyone, so don't offer a form that
  // pretends to send one. Say what to do instead.
  if (!emailConfigured) {
    return (
      <section aria-labelledby="reset-heading" className="mx-auto flex max-w-sm flex-col gap-4">
        <h1 id="reset-heading" className="text-display font-semibold">Reset your password</h1>
        <p role="note" className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-base">
          Password reset by email isn&apos;t available right now: Nodwright can&apos;t send email yet, so a reset link
          would never arrive.
        </p>
        <p className="text-base">
          If you remember your password, <a className="underline" href="/sign-in">sign in as usual</a>.
          {supportEmail ? (
            <>
              {" "}Otherwise email <a className="underline" href={`mailto:${supportEmail}`}>{supportEmail}</a> and say which
              address you signed up with. It can&apos;t be reset from this screen.
            </>
          ) : (
            <>
              {" "}There&apos;s no way to reset it from this screen yet. If someone invited you or runs this workspace for you, ask them for help.
            </>
          )}
        </p>
        <p className="text-sm text-muted"><a className="underline" href="/sign-in">Back to sign in</a></p>
      </section>
    );
  }

  return (
    <form action={onSubmit} className="mx-auto flex max-w-sm flex-col gap-4">
      <h1 className="text-display font-semibold">Reset your password</h1>
      {sentTo ? (
        <>
          <p role="status" className="text-base">
            If <strong className="break-all">{sentTo}</strong> has an account, a reset link is on its way. It expires in 1
            hour. Check spam or promotions if it doesn&apos;t show up in a minute or two.
          </p>
          <button type="button" className="self-start text-sm underline" onClick={() => setSentTo(null)}>
            Use a different email
          </button>
        </>
      ) : (
        <>
          <p className="text-base text-muted">Enter the email you sign in with and we&apos;ll send you a link to choose a new password.</p>
          <label className="flex flex-col gap-1 text-sm">
            Email
            <input name="email" type="email" required autoComplete="email" className={inputCls} />
          </label>
          <ErrorText message={error} />
          <button disabled={busy} className={buttonCls}>{busy ? "Sending…" : "Email me a reset link"}</button>
        </>
      )}
      <p className="text-sm text-muted"><a className="underline" href="/sign-in">Back to sign in</a></p>
    </form>
  );
}
