/**
 * Plain-language text for auth errors. The auth library returns terse codes
 * ("Email not verified", "Invalid email or password"); screens show these
 * instead. Pure functions so they can be unit tested without a browser.
 */

export interface AuthErrorLike {
  code?: string | null;
  message?: string | null;
  status?: number | null;
}

export const VERIFY_LINK_ERRORS = ["TOKEN_EXPIRED", "INVALID_TOKEN", "USER_NOT_FOUND", "INVALID_USER"] as const;

export function isEmailNotVerified(err: AuthErrorLike | null | undefined): boolean {
  if (!err) return false;
  return err.code === "EMAIL_NOT_VERIFIED" || /email not verified/i.test(err.message ?? "");
}

export function isAccountExists(err: AuthErrorLike | null | undefined): boolean {
  if (!err) return false;
  return (err.code ?? "").startsWith("USER_ALREADY_EXISTS") || /already exists/i.test(err.message ?? "");
}

export function isRateLimited(err: AuthErrorLike | null | undefined): boolean {
  return err?.status === 429;
}

export function friendlyAuthError(err: AuthErrorLike | null | undefined, context: "sign-in" | "sign-up" | "resend" | "reset" = "sign-in", opts: { canReset?: boolean } = {}): string {
  // Only suggest a reset when one can actually work (a mailer, or a support contact to ask).
  const canReset = opts.canReset ?? true;
  if (!err) return "That didn't work. Check your details and try again.";
  if (isRateLimited(err)) return "Too many attempts in a short time. Wait a minute, then try again.";
  if (isEmailNotVerified(err)) return "Confirm your email address first. Use the link we emailed you, or send a new one below.";
  if (isAccountExists(err)) return "There's already an account with this email. Sign in instead." + (canReset ? " If you've forgotten your password, reset it." : "");
  switch (err.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return canReset ? "That email and password don't match. Try again, or reset your password." : "That email and password don't match. Check them and try again.";
    case "INVALID_EMAIL":
      return "Enter a valid email address.";
    case "PASSWORD_TOO_SHORT":
      return "Use at least 12 characters for your password.";
    case "PASSWORD_TOO_LONG":
      return "That password is too long. Use 128 characters or fewer.";
    case "INVALID_TOKEN":
    case "TOKEN_EXPIRED":
      return context === "reset"
        ? "That reset link has expired or was already used. Request a fresh one."
        : "That link has expired or was already used. Sign in to get a new one.";
    case "EMAIL_ALREADY_VERIFIED":
      return "Your email is already confirmed. Sign in to continue.";
  }
  if (context === "resend") return "We couldn't send a new link just now. Try again in a minute.";
  return err.message?.trim() || "That didn't work. Check your details and try again.";
}

/** Message for the `?error=` code the verification link appends when it fails. */
export function verifyLinkErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  if (code === "TOKEN_EXPIRED") return "That confirmation link has expired. Sign in and we'll help you send a new one.";
  if ((VERIFY_LINK_ERRORS as readonly string[]).includes(code)) return "That confirmation link isn't valid any more. Sign in and we'll help you send a new one.";
  return null;
}

/** Only same-site paths: an absolute URL here would be an open redirect. */
export function safeNext(next: string | null | undefined): string | null {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : null;
}

/**
 * Where a verification link should land. /sign-in sends a signed-in visitor on
 * to `next`, and shows a friendly message when the link fails (`?error=`).
 */
export function verificationCallbackURL(next: string | null | undefined): string {
  const dest = safeNext(next) ?? "/orgs";
  return `/sign-in?next=${encodeURIComponent(dest)}`;
}
