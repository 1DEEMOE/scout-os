import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { getAuthPool } from "@wos/db";
import { brandEmailHtml, logger, MailBlocked, platformEmailConfigured, sendPlatformMail } from "@wos/core";
import { BRAND } from "../brand";

const ts = { createdAt: "created_at", updatedAt: "updated_at" } as const;

const pendingAuthMail = new Set<Promise<void>>();

/** Resolves when every auth email started so far has been sent or refused. Tests await it; production never needs to. */
export async function settleAuthMail(): Promise<void> {
  while (pendingAuthMail.size > 0) await Promise.allSettled([...pendingAuthMail]);
}

async function sendAuthMail(to: string, subject: string, text: string): Promise<void> {
  // The communication gate verifies that the recipient is a real account. Better Auth calls the mail hooks while the new user row is
  // still inside its sign-up transaction, where the gate's separate connection cannot see it. So delivery is detached from the
  // request, and a bounded retry (at most ~1.2 s) waits for the commit. The gate is NOT weakened: an address with no account is
  // still refused after the last attempt and nothing is sent.
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await sendPlatformMail("authentication", { to, subject, text, html: brandEmailHtml(text) });
      return;
    } catch (err) {
      const retryable = err instanceof MailBlocked && err.reason === "relationship_unverified" && attempt < 5;
      if (!retryable) {
        logger.warn({ err, subject }, "auth email delivery failed");
        return;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

function deliver(to: string, subject: string, text: string): Promise<void> {
  // Mail failures must not break auth flows. The "Check your email" screen (app/check-email.tsx) has a resend button, used after
  // sign-up, after an unverified sign-in attempt, and on the invite screen.
  const p = sendAuthMail(to, subject, text).finally(() => pendingAuthMail.delete(p));
  pendingAuthMail.add(p);
  return Promise.resolve();
}

/**
 * "Continue with Google" for people accepting an invite. Opt-in with
 * WOS_GOOGLE_SIGNIN=1 and the same Google OAuth client as the Gmail
 * integration (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET); the client must list
 * <BETTER_AUTH_URL>/api/auth/callback/google as a redirect URI. Off by default.
 * Live sign-in is UNVERIFIED until tested against a real Google client.
 */
export function googleSignInEnabled(): boolean {
  return process.env.WOS_GOOGLE_SIGNIN === "1" && !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET;
}

/**
 * WOS_REQUIRE_EMAIL_VERIFICATION=1 makes people confirm their email before
 * they can sign in. Only turn it on with a working platform mailer
 * (SMTP_URL + MAIL_FROM, or POSTMARK_SERVER_TOKEN + MAIL_FROM): with the MOCK
 * console sender no link is ever delivered, so new accounts can't get in.
 */
export function emailVerificationRequired(): boolean {
  return process.env.WOS_REQUIRE_EMAIL_VERIFICATION === "1";
}

export interface AuthBuildOptions {
  /** Defaults to emailVerificationRequired(). Tests pass it explicitly. */
  requireEmailVerification?: boolean;
}

let warnedNoMailer = false;

/** Builds an auth instance. The app uses getAuth(); tests may build their own. */
export function createAuth(options: AuthBuildOptions = {}) {
  const requireEmailVerification = options.requireEmailVerification ?? emailVerificationRequired();
  if (requireEmailVerification && !platformEmailConfigured() && !warnedNoMailer) {
    warnedNoMailer = true;
    // No address or link here: just the configuration problem.
    logger.warn(
      "WOS_REQUIRE_EMAIL_VERIFICATION=1 but no platform mailer is configured (SMTP_URL/MAIL_FROM unset): verification links are not delivered and new accounts cannot sign in",
    );
  }
  return build(requireEmailVerification);
}

function build(requireEmailVerification: boolean) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("BETTER_AUTH_SECRET must be at least 32 characters");
  return betterAuth({
    database: getAuthPool(),
    secret,
    baseURL: process.env.BETTER_AUTH_URL,
    ...(googleSignInEnabled()
      ? { socialProviders: { google: { clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! } } }
      : {}),
    emailAndPassword: {
      enabled: true,
      // Private staging: set WOS_DISABLE_SIGNUP=1 once the owner has registered, so nobody else can create an account.
      disableSignUp: process.env.WOS_DISABLE_SIGNUP === "1",
      minPasswordLength: 12,
      autoSignIn: true,
      // Off by default so existing deployments don't strand unverified users;
      // set WOS_REQUIRE_EMAIL_VERIFICATION=1 to enforce (needs a working mailer).
      requireEmailVerification,
      // Verification on: a sign-up with an address that already has an account
      // gets the same "check your email" answer as a new one (no account
      // probing), so tell the real owner what happened instead of sending nothing.
      onExistingUserSignUp: async ({ user }) => {
        const origin = (process.env.APP_ORIGIN ?? process.env.BETTER_AUTH_URL ?? "").replace(/\/+$/, "");
        await deliver(
          user.email,
          `You already have a ${BRAND.name} account`,
          `Someone (hopefully you) tried to create a ${BRAND.name} account with this email address, but one already exists.\n\nSign in: ${origin}/sign-in\nForgot your password? ${origin}/forgot-password\n\nIf you never confirmed this address, sign in and choose "Send confirmation link". If this wasn't you, you can ignore this email.`,
        );
      },
      sendResetPassword: async ({ user, url }) => {
        await deliver(
          user.email,
          `Reset your ${BRAND.name} password`,
          `A password reset was requested for your ${BRAND.name} account.\n\nReset your password: ${url}\n\nThis link expires in 1 hour. If you didn't request this, ignore it — your password is unchanged.`,
        );
      },
    },
    emailVerification: {
      sendOnSignUp: requireEmailVerification,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        await deliver(
          user.email,
          `Verify your ${BRAND.name} email`,
          `Welcome to ${BRAND.name}.\n\nVerify your email address: ${url}\n\nThis link expires in 1 hour.`,
        );
      },
    },
    // Database-backed so limits hold across restarts and multiple replicas.
    // The rate_limits table is global (no tenant), created in migration 0015.
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "rate_limits",
      fields: { lastRequest: "last_request" },
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 10 },
        "/request-password-reset": { window: 300, max: 5 },
        "/reset-password": { window: 300, max: 10 },
        "/send-verification-email": { window: 300, max: 5 },
      },
    },
    // Map the library's models onto our snake_case tables (migrations/0001_init.sql).
    user: { modelName: "users", fields: { emailVerified: "email_verified", ...ts } },
    session: {
      modelName: "auth_sessions",
      fields: { userId: "user_id", expiresAt: "expires_at", ipAddress: "ip_address", userAgent: "user_agent", ...ts },
    },
    account: {
      modelName: "auth_accounts",
      fields: {
        userId: "user_id",
        accountId: "account_id",
        providerId: "provider_id",
        accessToken: "access_token",
        refreshToken: "refresh_token",
        idToken: "id_token",
        accessTokenExpiresAt: "access_token_expires_at",
        refreshTokenExpiresAt: "refresh_token_expires_at",
        ...ts,
      },
    },
    verification: { modelName: "auth_verifications", fields: { expiresAt: "expires_at", ...ts } },
    plugins: [nextCookies()],
  });
}

let instance: ReturnType<typeof build> | undefined;

/** Created on first use so builds don't need database credentials. */
export function getAuth() {
  instance ??= createAuth();
  return instance;
}

export async function getSessionUserId(headers: Headers): Promise<string | null> {
  const session = await getAuth().api.getSession({ headers });
  return session?.user.id ?? null;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
}

export async function getSessionUser(headers: Headers): Promise<SessionUser | null> {
  const session = await getAuth().api.getSession({ headers });
  if (!session) return null;
  const u = session.user;
  return { id: u.id, name: u.name ?? "", email: u.email, emailVerified: Boolean(u.emailVerified) };
}
