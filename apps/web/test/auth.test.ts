import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { ConsoleMailSender, setMailSenderForTests } from "@wos/core";
import { createAuth, getAuth, getSessionUserId, settleAuthMail } from "../src/server/auth";
import { ownerQuery, resetDb } from "../../../packages/db/test/helpers";

// Exercises the real auth library against Postgres: sign-up persists a user,
// the password is hashed, and a session token resolves back to that user.
// Password reset uses the MOCK console mailer only (no real delivery).

let mail: ConsoleMailSender;

beforeEach(async () => {
  await resetDb();
  mail = new ConsoleMailSender();
  setMailSenderForTests(mail);
});

afterAll(async () => {
  await closePool();
});

describe("email and password auth", () => {
  it("signs up, stores a hashed password, and resolves the session", async () => {
    const res = await getAuth().api.signUpEmail({
      body: { name: "Dana", email: "Dana@Example.test", password: "correct horse battery" },
      asResponse: true,
    });
    expect(res.status).toBe(200);

    const [user] = await ownerQuery<{ id: string; email: string }>("SELECT id, email FROM users");
    expect(user?.email).toBe("dana@example.test");

    const [acct] = await ownerQuery<{ password: string }>("SELECT password FROM auth_accounts WHERE user_id = $1", [user!.id]);
    expect(acct?.password).toBeTruthy();
    expect(acct?.password).not.toContain("correct horse battery");

    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("better-auth.session_token");
    const headers = new Headers({ cookie: cookie.split(";")[0]! });
    expect(await getSessionUserId(headers)).toBe(user!.id);
  });

  it("rejects short passwords and wrong passwords", async () => {
    await expect(
      getAuth().api.signUpEmail({ body: { name: "E", email: "e@example.test", password: "short" } }),
    ).rejects.toBeTruthy();
    await getAuth().api.signUpEmail({ body: { name: "F", email: "f@example.test", password: "a long enough password" } });
    await expect(
      getAuth().api.signInEmail({ body: { email: "f@example.test", password: "the wrong password" } }),
    ).rejects.toBeTruthy();
  });

  it("returns no user for a missing or forged session cookie", async () => {
    expect(await getSessionUserId(new Headers())).toBeNull();
    expect(await getSessionUserId(new Headers({ cookie: "better-auth.session_token=forged.value" }))).toBeNull();
  });
});

describe("password reset", () => {
  const PASSWORD = "original password long";
  const NEXT = "replacement password long";

  async function signUp(email: string) {
    await getAuth().api.signUpEmail({ body: { name: "Pat", email, password: PASSWORD } });
  }

  async function tokenFromMail(): Promise<string> {
    await settleAuthMail();
    expect(mail.sent).toHaveLength(1);
    expect(mail.mock).toBe(true);
    const text = mail.sent[0]!.text;
    // Better Auth puts the raw token in the path; we never log the body in production.
    const m = text.match(/\/reset-password\/([A-Za-z0-9_-]+)/);
    expect(m?.[1], "reset token in mock mail").toBeTruthy();
    return m![1]!;
  }

  it("does not reveal whether an email has an account", async () => {
    await signUp("known@example.test");
    await settleAuthMail();
    mail.sent.length = 0;
    const known = await getAuth().api.requestPasswordReset({ body: { email: "known@example.test", redirectTo: "/reset-password" } });
    const unknown = await getAuth().api.requestPasswordReset({ body: { email: "nobody@example.test", redirectTo: "/reset-password" } });
    expect(known).toMatchObject({ status: true });
    expect(unknown).toMatchObject({ status: true });
    expect(known.message).toBe(unknown.message);
    // Only the known address gets a mock email.
    await settleAuthMail();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("known@example.test");
  });

  it("stores a verification row that expires, resets with the token, and refuses reuse", async () => {
    await signUp("reset@example.test");
    await settleAuthMail();
    mail.sent.length = 0;
    await getAuth().api.requestPasswordReset({ body: { email: "reset@example.test", redirectTo: "/reset-password" } });
    const token = await tokenFromMail();

    const rows = await ownerQuery<{ identifier: string; value: string; expires_at: Date }>(
      "SELECT identifier, value, expires_at FROM auth_verifications WHERE identifier LIKE 'reset-password:%'",
    );
    expect(rows).toHaveLength(1);
    // Identifier holds the library token key; the password itself stays hashed in auth_accounts.
    expect(rows[0]!.identifier).toBe(`reset-password:${token}`);
    expect(rows[0]!.expires_at.getTime()).toBeGreaterThan(Date.now());
    expect(rows[0]!.expires_at.getTime()).toBeLessThanOrEqual(Date.now() + 3_600_000 + 5_000);

    const [before] = await ownerQuery<{ password: string }>(
      "SELECT password FROM auth_accounts WHERE user_id = (SELECT id FROM users WHERE email = 'reset@example.test')",
    );
    await getAuth().api.resetPassword({ body: { newPassword: NEXT, token } });
    const [after] = await ownerQuery<{ password: string }>(
      "SELECT password FROM auth_accounts WHERE user_id = (SELECT id FROM users WHERE email = 'reset@example.test')",
    );
    expect(after!.password).not.toBe(before!.password);
    expect(after!.password).not.toContain(NEXT);

    // Single-use: the verification row is consumed.
    const left = await ownerQuery("SELECT 1 FROM auth_verifications WHERE identifier = $1", [`reset-password:${token}`]);
    expect(left).toHaveLength(0);
    await expect(getAuth().api.resetPassword({ body: { newPassword: "another password xx", token } })).rejects.toBeTruthy();

    // New password works; old one does not.
    await expect(getAuth().api.signInEmail({ body: { email: "reset@example.test", password: PASSWORD } })).rejects.toBeTruthy();
    const signed = await getAuth().api.signInEmail({ body: { email: "reset@example.test", password: NEXT } });
    expect(signed.user.email).toBe("reset@example.test");
  });

  it("rejects an expired reset token", async () => {
    await signUp("stale@example.test");
    await settleAuthMail();
    mail.sent.length = 0;
    await getAuth().api.requestPasswordReset({ body: { email: "stale@example.test", redirectTo: "/reset-password" } });
    const token = await tokenFromMail();
    await ownerQuery("UPDATE auth_verifications SET expires_at = now() - interval '1 minute' WHERE identifier = $1", [
      `reset-password:${token}`,
    ]);
    await expect(getAuth().api.resetPassword({ body: { newPassword: NEXT, token } })).rejects.toBeTruthy();
  });
});

// Verification OFF is what production runs today (no mailer). Verification ON
// is exercised with its own auth instance and the MOCK console mailer only.
describe("email verification off", () => {
  it("signs a new account straight in and sends no verification email", async () => {
    const res = await getAuth().api.signUpEmail({
      body: { name: "Off", email: "off@example.test", password: "a long enough password", callbackURL: "/sign-in?next=%2Forgs" },
      asResponse: true,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string | null };
    expect(body.token).toBeTruthy();
    expect(res.headers.get("set-cookie") ?? "").toContain("better-auth.session_token");
    await settleAuthMail();
    expect(mail.sent).toHaveLength(0);
    // Unverified accounts can sign in.
    const signed = await getAuth().api.signInEmail({ body: { email: "off@example.test", password: "a long enough password" } });
    expect(signed.user.emailVerified).toBe(false);
  });

  it("reports an existing account on sign-up so the screen can offer sign-in", async () => {
    await getAuth().api.signUpEmail({ body: { name: "Dup", email: "dup-off@example.test", password: "a long enough password" } });
    await expect(
      getAuth().api.signUpEmail({ body: { name: "Dup", email: "dup-off@example.test", password: "another long password" } }),
    ).rejects.toMatchObject({ body: { code: expect.stringMatching(/^USER_ALREADY_EXISTS/) } });
  });
});

describe("email verification on (MOCK mailer)", () => {
  const PW = "verify me please long";
  const CALLBACK = "/sign-in?next=%2Forgs";
  const auth = createAuth({ requireEmailVerification: true });

  function linkFromMail(index = 0): URL {
    const text = mail.sent[index]!.text;
    const m = text.match(/https?:\/\/\S+\/verify-email\?\S+/);
    expect(m?.[0], "verification link in mock mail").toBeTruthy();
    return new URL(m![0]);
  }

  it("creates the account without a session and emails a link that returns to the callback", async () => {
    const res = await auth.api.signUpEmail({
      body: { name: "Vera", email: "vera@example.test", password: PW, callbackURL: CALLBACK },
      asResponse: true,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string | null };
    expect(body.token).toBeNull();
    expect(res.headers.get("set-cookie") ?? "").not.toContain("better-auth.session_token=");
    await settleAuthMail();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("vera@example.test");
    expect(mail.sent[0]!.subject).toMatch(/verify/i);
    expect(linkFromMail().searchParams.get("callbackURL")).toBe(CALLBACK);
  });

  it("refuses sign-in with EMAIL_NOT_VERIFIED until the link is opened, then signs in", async () => {
    await auth.api.signUpEmail({ body: { name: "Vic", email: "vic@example.test", password: PW, callbackURL: CALLBACK } });
    await expect(auth.api.signInEmail({ body: { email: "vic@example.test", password: PW } })).rejects.toMatchObject({
      body: { code: "EMAIL_NOT_VERIFIED" },
    });

    // Opening the link verifies, signs in (autoSignInAfterVerification) and redirects to the callback.
    await settleAuthMail();
    const link = linkFromMail();
    const opened = await auth.handler(new Request(`http://localhost:3000/api/auth/verify-email${link.search}`));
    expect(opened.status).toBe(302);
    expect(opened.headers.get("location")).toBe(CALLBACK);
    const cookie = opened.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("better-auth.session_token");
    const headers = new Headers({ cookie: cookie.split(";")[0]! });
    const session = await auth.api.getSession({ headers });
    expect(session?.user.email).toBe("vic@example.test");
    expect(session?.user.emailVerified).toBe(true);

    const signed = await auth.api.signInEmail({ body: { email: "vic@example.test", password: PW } });
    expect(signed.user.email).toBe("vic@example.test");
  });

  it("resends a fresh link on request, and answers the same for unknown addresses", async () => {
    await auth.api.signUpEmail({ body: { name: "Rhea", email: "rhea@example.test", password: PW, callbackURL: CALLBACK } });
    await settleAuthMail();
    mail.sent.length = 0;
    const known = await auth.api.sendVerificationEmail({ body: { email: "rhea@example.test", callbackURL: CALLBACK } });
    const unknown = await auth.api.sendVerificationEmail({ body: { email: "nobody-here@example.test", callbackURL: CALLBACK } });
    expect(known).toMatchObject({ status: true });
    expect(unknown).toMatchObject({ status: true });
    await settleAuthMail();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("rhea@example.test");
    expect(linkFromMail().searchParams.get("callbackURL")).toBe(CALLBACK);
  });

  it("answers a duplicate sign-up like a new one, and tells the real owner by email", async () => {
    await auth.api.signUpEmail({ body: { name: "Owen", email: "owen@example.test", password: PW } });
    await settleAuthMail();
    mail.sent.length = 0;
    const res = await auth.api.signUpEmail({ body: { name: "Imposter", email: "owen@example.test", password: "someone else typed this" } });
    expect(res.token).toBeNull();
    await settleAuthMail();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("owen@example.test");
    expect(mail.sent[0]!.subject).toMatch(/already have/i);
    expect(mail.sent[0]!.text).toContain("http://localhost:3000/sign-in");
    expect(mail.sent[0]!.text).not.toContain("someone else typed this");
  });

  it("sends a broken link back to the callback with an error code the screen explains", async () => {
    const opened = await auth.handler(
      new Request(`http://localhost:3000/api/auth/verify-email?token=not-a-real-token&callbackURL=${encodeURIComponent(CALLBACK)}`),
    );
    expect(opened.status).toBe(302);
    expect(opened.headers.get("location")).toBe(`${CALLBACK}&error=INVALID_TOKEN`);
    expect(opened.headers.get("set-cookie") ?? "").not.toContain("better-auth.session_token=");
  });
});
