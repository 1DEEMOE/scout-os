"use client";
import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { friendlyAuthError } from "@/lib/auth-messages";
import { quietButtonCls } from "./ui";

const COOLDOWN_SECONDS = 30;

/**
 * Shown when an account exists but its email isn't confirmed yet: right after
 * sign-up (verification on), after an unverified sign-in attempt, and on the
 * invite screen. Says honestly whether an email could have been sent.
 */
export function CheckEmail({
  email,
  callbackURL,
  emailConfigured,
  reason,
  onBack,
  backLabel = "Use a different email",
  signInHref = "/sign-in",
  headingLevel = 1,
  supportEmail = null,
}: {
  email: string;
  /** Same-site path the verification link lands on. */
  callbackURL: string;
  /** False when this server has no mailer (MOCK sender): nothing is delivered. */
  emailConfigured: boolean;
  reason: "signed-up" | "sign-in-blocked";
  /** Optional contact for when no email can be sent. */
  supportEmail?: string | null;
  onBack?: () => void;
  backLabel?: string;
  /** Where "Back to sign in" goes; null hides it (the invite screen has its own). */
  signInHref?: string | null;
  /** 2 where the page already has its own h1 (the invite screen). */
  headingLevel?: 1 | 2;
}) {
  const Heading = headingLevel === 1 ? "h1" : "h2";
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(reason === "signed-up" ? COOLDOWN_SECONDS : 0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  async function resend() {
    setBusy(true);
    setError(null);
    setStatus(null);
    const res = await authClient.sendVerificationEmail({ email, callbackURL });
    setBusy(false);
    if (res.error) {
      setError(friendlyAuthError(res.error, "resend"));
      return;
    }
    setStatus("A new link is on its way. It can take a minute to arrive; check spam or promotions too.");
    setCooldown(COOLDOWN_SECONDS);
  }

  return (
    <section aria-labelledby="check-email-heading" className="flex flex-col gap-4">
      <Heading id="check-email-heading" className={headingLevel === 1 ? "text-display font-semibold" : "text-xl font-semibold"}>
        {emailConfigured && reason === "signed-up" ? "Check your email" : "Confirm your email"}
      </Heading>
      {emailConfigured ? (
        <p className="text-base">
          {reason === "signed-up" ? "We sent an email to " : "Your email isn't confirmed yet. We can send a confirmation link to "}
          <strong className="break-all">{email}</strong>
          {reason === "signed-up"
            ? ". Open the link in it on this device to confirm your address and finish setting up. The link expires in 1 hour."
            : ". Open it on this device and you'll be signed in. The link expires in 1 hour."}
        </p>
      ) : (
        <p role="note" className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-base">
          This account needs a confirmed email before it can sign in, but Nodwright can&apos;t send email right now, so no
          confirmation link could be sent to <strong className="break-all">{email}</strong>.
          {supportEmail ? (
            <> Email <a className="underline" href={`mailto:${supportEmail}`}>{supportEmail}</a> from that address and ask for it to be confirmed.</>
          ) : (
            <> Ask whoever invited you or runs this workspace to confirm it.</>
          )}
        </p>
      )}
      {emailConfigured && (
        <div className="flex flex-col gap-2">
          <button type="button" onClick={() => void resend()} disabled={busy || cooldown > 0} className={`${quietButtonCls} self-start`}>
            {busy ? "Sending…" : cooldown > 0 ? `Resend link (${cooldown}s)` : reason === "signed-up" ? "Resend link" : "Send confirmation link"}
          </button>
          {status && <p role="status" className="text-sm text-accent">{status}</p>}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        </div>
      )}
      {reason === "signed-up" && emailConfigured && (
        <p className="text-sm text-muted">Didn&apos;t get it? Check spam, or wait 30 seconds and resend. Already have an account with this email? Sign in instead.</p>
      )}
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted">
        {onBack && <button type="button" className="underline" onClick={onBack}>{backLabel}</button>}
        {signInHref && <a className="underline" href={signInHref}>Back to sign in</a>}
      </p>
    </section>
  );
}
