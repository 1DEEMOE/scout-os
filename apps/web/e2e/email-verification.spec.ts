import { createHmac } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * Sign-up, sign-in and invites with email verification OFF (production today:
 * no mailer) and ON, against three servers sharing one database:
 *   3100  verification off, MOCK mailer        (playwright.config.ts `env`)
 *   3101  verification on,  MOCK mailer        (nothing can be delivered)
 *   3102  verification on,  SMTP into a local sink (e2e/smtp-sink.ts)
 * Synthetic @e2e.test addresses only; the sink never relays.
 */
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { password: string };
const OFF = `http://localhost:${process.env.E2E_PORT ?? "3100"}`;
const ON_MOCK = `http://localhost:${process.env.E2E_VERIFY_MOCK_PORT ?? "3101"}`;
const ON_SMTP = `http://localhost:${process.env.E2E_VERIFY_SMTP_PORT ?? "3102"}`;
const SECRET = "e2e-secret-e2e-secret-e2e-secret-000"; // playwright.config.ts BETTER_AUTH_SECRET
const MAIL_DIR = path.resolve(import.meta.dirname, "../test-results/mail");
const PW = "synthetic passphrase 42";
const RAW = /Email not verified|Invalid email or password|User already exists/;

const unique = (tag: string) => `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e4)}@e2e.test`;

async function axe(page: Page, where: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`), `axe on ${where}`).toEqual([]);
}

async function signUp(page: Page, base: string, email: string, name = "Synthetic Tester") {
  await page.goto(`${base}/sign-up`);
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PW);
  await page.getByRole("button", { name: "Create account" }).click();
}

async function signIn(page: Page, base: string, email: string, password = PW) {
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** HS256 token in the shape the auth library's /verify-email expects (MOCK mailer: no email to read it from). */
function verificationToken(email: string, expiresInSec = 3600): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ email: email.toLowerCase(), iat: now, exp: now + expiresInSec })}`;
  return `${body}.${createHmac("sha256", SECRET).update(body).digest("base64url")}`;
}

/** Decoded text of every message the sink has stored for this recipient, oldest first. */
function mailTo(email: string): string[] {
  if (!existsSync(MAIL_DIR)) return [];
  return readdirSync(MAIL_DIR)
    .sort()
    .map((f) => readFileSync(path.join(MAIL_DIR, f), "utf8"))
    .filter((m) => m.toLowerCase().includes(email.toLowerCase()))
    .map((m) => m.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))));
}

async function waitForMail(email: string, count: number): Promise<string[]> {
  await expect.poll(() => mailTo(email).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(count);
  return mailTo(email);
}

function verifyLink(message: string): string {
  const m = message.match(/https?:\/\/[^\s"<>]+\/verify-email\?[^\s"<>]+/);
  expect(m?.[0], "verification link in the email").toBeTruthy();
  return m![0].replace(/&amp;/g, "&");
}

test.describe("verification off (production today)", () => {
  test("sign-up goes straight to a first-run welcome, with no talk of emails", async ({ page }) => {
    const email = unique("off");
    await signUp(page, OFF, email, "Robin Fields");
    await expect(page).toHaveURL(/\/orgs$/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { level: 1, name: /Welcome to Nodwright, Robin/ })).toBeVisible();
    await expect(page.getByText("not in any workspace")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Your business" })).toBeVisible();
    await expect(page.getByText(/verification email|check your email/i)).toHaveCount(0);
    // Signed in: the auth pages send you on instead of showing a form.
    await page.goto(`${OFF}/sign-in`);
    await expect(page).toHaveURL(/\/orgs$/);
    await page.goto(`${OFF}/sign-up?next=${encodeURIComponent("/help")}`);
    await expect(page).toHaveURL(/\/help$/);
  });

  test("an existing email and a wrong password get plain answers, not library codes", async ({ browser }) => {
    const page = await (await browser.newContext()).newPage();
    await signUp(page, OFF, "owner@e2e.test");
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("already an account with this email");
    await expect(page.getByRole("link", { name: "Sign in instead" })).toBeVisible();
    await expect(page.getByText(RAW)).toHaveCount(0);

    await signIn(page, OFF, "owner@e2e.test", "definitely the wrong one");
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("don't match");
    await expect(page.getByText(RAW)).toHaveCount(0);
  });

  test("forgot password without a mailer says so instead of pretending to send", async ({ page }) => {
    await page.goto(`${OFF}/forgot-password`);
    await expect(page.getByRole("note")).toContainText("can't send email");
    await expect(page.getByLabel("Email")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /reset link/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Back to sign in" })).toBeVisible();
    await axe(page, "forgot password, no mailer");
  });

  test("a seeded user still signs in normally", async ({ page }) => {
    for (let attempt = 0; ; attempt++) {
      await signIn(page, OFF, "owner@e2e.test", seed.password);
      try {
        await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 });
        break;
      } catch (err) {
        if (attempt >= 4) throw err;
        await page.waitForTimeout(11_000);
      }
    }
    await expect(page.getByRole("heading", { level: 1, name: "Your workspaces" })).toBeVisible();
  });
});

test.describe("verification on, MOCK mailer (nothing can be delivered)", () => {
  test("sign-up and sign-in explain that no link was sent; a valid link signs you in", async ({ page }) => {
    const email = unique("onmock");
    await signUp(page, ON_MOCK, email);
    await expect(page.getByRole("heading", { level: 1, name: "Confirm your email" })).toBeVisible();
    await expect(page.getByRole("note")).toContainText("no confirmation link could be sent");
    await expect(page.getByRole("note")).toContainText(email);
    await expect(page.getByRole("button", { name: /Resend|Send confirmation/ })).toHaveCount(0);
    await expect(page).toHaveURL(/\/sign-up$/); // no bounce through /orgs
    await axe(page, "confirm email, no mailer");

    await signIn(page, ON_MOCK, email);
    await expect(page.getByRole("heading", { level: 1, name: "Confirm your email" })).toBeVisible();
    await expect(page.getByText(RAW)).toHaveCount(0);

    // A broken link lands on sign-in with a plain explanation.
    await page.goto(`${ON_MOCK}/api/auth/verify-email?token=broken&callbackURL=${encodeURIComponent("/sign-in?next=/orgs")}`);
    await expect(page).toHaveURL(/\/sign-in\?/);
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("isn't valid any more");

    // The operator's link (here: signed with the e2e secret) confirms and signs in.
    await page.goto(`${ON_MOCK}/api/auth/verify-email?token=${verificationToken(email)}&callbackURL=${encodeURIComponent("/sign-in?next=/orgs")}`);
    await expect(page).toHaveURL(/\/orgs$/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { level: 1, name: /Welcome to Nodwright/ })).toBeVisible();
  });
});

test.describe("verification on, SMTP sink", () => {
  test("check-your-email screen, resend, and the emailed link lands in the app", async ({ page }) => {
    test.setTimeout(120_000);
    const email = unique("onsmtp");
    await signUp(page, ON_SMTP, email, "Casey Grant");
    await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();
    const resend = page.getByRole("button", { name: /Resend link/ });
    await expect(resend).toBeDisabled(); // short cooldown right after sign-up
    const first = await waitForMail(email, 1);
    expect(first[0]).toMatch(/Subject: Verify your Nodwright email/);
    await axe(page, "check your email");

    await expect(resend).toBeEnabled({ timeout: 40_000 });
    await resend.click();
    await expect(page.getByRole("status")).toContainText("new link is on its way");
    const both = await waitForMail(email, 2);

    await page.goto(verifyLink(both.at(-1)!));
    await expect(page).toHaveURL(/\/orgs$/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { level: 1, name: /Welcome to Nodwright, Casey/ })).toBeVisible();
  });

  test("an unverified sign-in offers to send a confirmation link instead of a raw error", async ({ browser }) => {
    const email = unique("onsmtp-signin");
    const page = await (await browser.newContext()).newPage();
    await signUp(page, ON_SMTP, email);
    await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
    await waitForMail(email, 1);

    const other = await (await browser.newContext()).newPage();
    await signIn(other, ON_SMTP, email);
    await expect(other.getByRole("heading", { level: 1, name: "Confirm your email" })).toBeVisible();
    await expect(other.getByText(RAW)).toHaveCount(0);
    await other.getByRole("button", { name: "Send confirmation link" }).click();
    await expect(other.getByRole("status")).toContainText("new link is on its way");
    const mails = await waitForMail(email, 2);
    await other.goto(verifyLink(mails.at(-1)!));
    await expect(other).toHaveURL(/\/orgs$/, { timeout: 15_000 });
  });

  test("an invited person confirms their email and comes back into the workspace", async ({ browser }) => {
    test.setTimeout(120_000);
    const clientEmail = unique("invitee");
    // The operator (on the main server) creates a client workspace and its link.
    const ops = await (await browser.newContext()).newPage();
    for (let attempt = 0; ; attempt++) {
      await signIn(ops, OFF, "mock-admin@e2e.test", seed.password);
      try {
        await expect(ops).toHaveURL(/\/orgs$/, { timeout: 5000 });
        break;
      } catch (err) {
        if (attempt >= 4) throw err;
        await ops.waitForTimeout(11_000);
      }
    }
    await ops.goto(`${OFF}/admin/clients`);
    await ops.getByLabel("Business name").fill("Verify Roofing (synthetic)");
    await ops.getByLabel("Trade").selectOption("roofing");
    await ops.getByLabel(/Service-area ZIP/).fill("30303");
    await ops.getByLabel("Client's email").fill(clientEmail);
    await ops.getByLabel("Type it again to confirm").fill(clientEmail);
    await ops.getByRole("button", { name: "Create workspace and link" }).click();
    const invite = new URL(await ops.getByLabel("Invite link").inputValue());

    // The client opens it on the verification-on server.
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${ON_SMTP}${invite.pathname}${invite.search}`);
    await page.getByLabel("Create a password").fill(PW);
    await page.getByRole("button", { name: "Open my workspace" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Check your email" })).toBeVisible();
    await axe(page, "invite: check your email");
    await expect(page.getByText(RAW)).toHaveCount(0);
    const mails = await waitForMail(clientEmail, 1);
    const link = verifyLink(mails[0]!);
    expect(decodeURIComponent(new URL(link).searchParams.get("callbackURL") ?? "")).toContain("/accept-invite?");

    await page.goto(link);
    await expect(page).toHaveURL(/\/orgs\/[^/]+\/welcome/, { timeout: 30_000 });
  });
});

test.describe("no mailer and no support contact set (the main e2e server)", () => {
  test("forgot password gives neutral, honest wording and promises no reset", async ({ page }) => {
    await page.goto(`${OFF}/forgot-password`);
    await expect(page).toHaveTitle(/Reset your password/);
    await expect(page.getByRole("note")).toContainText("isn't available right now");
    await expect(page.getByText(/no way to reset it from this screen yet/i)).toBeVisible();
    await expect(page.getByText(/we'll reset it for you/i)).toHaveCount(0);
    await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
    await page.goto(`${OFF}/help`);
    await expect(page.getByRole("heading", { name: "Need a hand?" })).toHaveCount(0);
  });
});
