"use client";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { authClient } from "@/lib/auth-client";
import {
  friendlyAuthError,
  isAccountExists,
  isEmailNotVerified,
  safeNext,
  verificationCallbackURL,
  verifyLinkErrorMessage,
} from "@/lib/auth-messages";
import { BRAND } from "@/brand";
import { buttonCls, ErrorText, inputCls } from "./ui";
import { CheckEmail } from "./check-email";

export interface AuthFormProps {
  mode: "sign-in" | "sign-up";
  /** WOS_REQUIRE_EMAIL_VERIFICATION=1 on the server. */
  requireVerification: boolean;
  /** A real mailer is configured (not the MOCK console sender). */
  emailConfigured: boolean;
  /** Optional contact shown when no email can be sent (WOS_SUPPORT_EMAIL). */
  supportEmail?: string | null;
}

function Form({ mode, requireVerification, emailConfigured, supportEmail = null }: AuthFormProps) {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const linkError = verifyLinkErrorMessage(params.get("error"));
  // A reset only helps when it can reach someone: a real mailer, or a contact to ask.
  const canReset = emailConfigured || !!supportEmail;
  const passwordReset = mode === "sign-in" && params.get("reset") === "1";
  const [error, setError] = useState<string | null>(null);
  const [accountExists, setAccountExists] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ email: string; reason: "signed-up" | "sign-in-blocked" } | null>(null);
  const [email, setEmail] = useState("");

  const signInHref = next ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in";
  const signUpHref = next ? `/sign-up?next=${encodeURIComponent(next)}` : "/sign-up";

  async function onSubmit(form: FormData) {
    setBusy(true);
    setError(null);
    setAccountExists(false);
    const emailValue = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const callbackURL = verificationCallbackURL(next);
    const res =
      mode === "sign-up"
        ? await authClient.signUp.email({ email: emailValue, password, name: String(form.get("name") ?? "").trim(), callbackURL })
        : await authClient.signIn.email({ email: emailValue, password, callbackURL });
    if (res.error) {
      setBusy(false);
      if (isEmailNotVerified(res.error)) {
        setPending({ email: emailValue, reason: "sign-in-blocked" });
        return;
      }
      if (mode === "sign-up" && isAccountExists(res.error)) setAccountExists(true);
      setError(friendlyAuthError(res.error, mode, { canReset }));
      return;
    }
    // Verification on: the account exists but has no session until the link is opened.
    if (mode === "sign-up" && (requireVerification || !res.data?.token)) {
      setBusy(false);
      setPending({ email: emailValue, reason: "signed-up" });
      return;
    }
    // Keep the button disabled while the next page loads.
    router.push(next ?? "/orgs");
    router.refresh();
  }

  if (pending) {
    return (
      <div className="mx-auto flex max-w-sm flex-col gap-4">
        <CheckEmail
          email={pending.email}
          callbackURL={verificationCallbackURL(next)}
          emailConfigured={emailConfigured}
          supportEmail={supportEmail}
          reason={pending.reason}
          signInHref={pending.reason === "signed-up" ? signInHref : null}
          backLabel={pending.reason === "signed-up" ? "Use a different email" : "Try a different account"}
          onBack={() => {
            setPending(null);
            setError(null);
          }}
        />
      </div>
    );
  }

  return (
    <form action={onSubmit} className="mx-auto flex max-w-sm flex-col gap-4">
      <div>
        <h1 className="text-display font-semibold">{mode === "sign-up" ? `Create your ${BRAND.name} account` : `Sign in to ${BRAND.name}`}</h1>
        <p className="mt-1 text-sm text-muted">{BRAND.tagline}</p>
      </div>
      {passwordReset && <p role="status" className="text-sm text-accent">Your password was changed. Sign in with the new one.</p>}
      {linkError && <p role="alert" className="text-base text-danger">{linkError}</p>}
      {mode === "sign-up" && (
        <label className="flex flex-col gap-1 text-sm">
          Name
          <input name="name" required maxLength={120} autoComplete="name" className={inputCls} />
        </label>
      )}
      <label className="flex flex-col gap-1 text-sm">
        Email
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={inputCls}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Password
        <input
          name="password"
          type="password"
          required
          minLength={mode === "sign-up" ? 12 : 1}
          maxLength={128}
          autoComplete={mode === "sign-up" ? "new-password" : "current-password"}
          className={inputCls}
        />
        {mode === "sign-up" && <span className="text-xs text-muted">At least 12 characters. A short phrase works well.</span>}
      </label>
      <ErrorText message={error} />
      {accountExists && (
        <p className="-mt-2 text-sm">
          <a className="underline" href={signInHref}>Sign in instead</a>{canReset && <> · <a className="underline" href="/forgot-password">Reset password</a></>}
        </p>
      )}
      <button disabled={busy} className={buttonCls}>
        {busy ? (mode === "sign-up" ? "Creating your account…" : "Signing in…") : mode === "sign-up" ? "Create account" : "Sign in"}
      </button>
      <p className="text-sm text-muted">
        {mode === "sign-up" ? (
          <>Have an account? <a className="underline" href={signInHref}>Sign in</a></>
        ) : (
          <>New here? <a className="underline" href={signUpHref}>Create an account</a></>
        )}
      </p>
      {mode === "sign-in" && (
        <p className="text-sm text-muted"><a className="underline" href="/forgot-password">Forgot your password?</a></p>
      )}
      <p className="text-sm text-muted"><a className="underline" href="/pricing">Plans and pricing</a></p>
    </form>
  );
}

export function AuthForm(props: AuthFormProps) {
  return (
    <Suspense>
      <Form {...props} />
    </Suspense>
  );
}
