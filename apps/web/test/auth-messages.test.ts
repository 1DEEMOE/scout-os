import { describe, expect, it } from "vitest";
import {
  friendlyAuthError,
  isAccountExists,
  isEmailNotVerified,
  safeNext,
  verificationCallbackURL,
  verifyLinkErrorMessage,
} from "../src/lib/auth-messages";

// Screens never show the auth library's raw codes ("Email not verified").
describe("auth error messages", () => {
  it("recognises an unverified-email refusal by code or message", () => {
    expect(isEmailNotVerified({ code: "EMAIL_NOT_VERIFIED", status: 403 })).toBe(true);
    expect(isEmailNotVerified({ message: "Email not verified" })).toBe(true);
    expect(isEmailNotVerified({ code: "INVALID_EMAIL_OR_PASSWORD" })).toBe(false);
    expect(isEmailNotVerified(null)).toBe(false);
  });

  it("recognises an existing account", () => {
    expect(isAccountExists({ code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" })).toBe(true);
    expect(isAccountExists({ code: "USER_ALREADY_EXISTS" })).toBe(true);
    expect(isAccountExists({ code: "INVALID_EMAIL" })).toBe(false);
  });

  it("maps codes to plain language and never echoes the raw library text", () => {
    const raw = ["Email not verified", "Invalid email or password", "User already exists. Use another email.", "Password too short"];
    const cases = [
      { code: "EMAIL_NOT_VERIFIED", message: raw[0] },
      { code: "INVALID_EMAIL_OR_PASSWORD", message: raw[1] },
      { code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL", message: raw[2] },
      { code: "PASSWORD_TOO_SHORT", message: raw[3] },
    ];
    for (const c of cases) {
      const text = friendlyAuthError(c);
      expect(raw).not.toContain(text);
      expect(text.length).toBeGreaterThan(10);
    }
    expect(friendlyAuthError({ code: "PASSWORD_TOO_SHORT" })).toMatch(/12 characters/);
    expect(friendlyAuthError({ code: "EMAIL_NOT_VERIFIED" })).toMatch(/confirm your email/i);
  });

  it("suggests a password reset only when one can work", () => {
    const wrong = { code: "INVALID_EMAIL_OR_PASSWORD" };
    expect(friendlyAuthError(wrong)).toMatch(/reset your password/i);
    expect(friendlyAuthError(wrong, "sign-in", { canReset: true })).toMatch(/reset your password/i);
    expect(friendlyAuthError(wrong, "sign-in", { canReset: false })).not.toMatch(/reset/i);
    const exists = { code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" };
    expect(friendlyAuthError(exists, "sign-up", { canReset: false })).not.toMatch(/reset/i);
    expect(friendlyAuthError(exists, "sign-up", { canReset: true })).toMatch(/reset/i);
  });

  it("explains rate limits and resend failures", () => {
    expect(friendlyAuthError({ status: 429, message: "Too many requests" })).toMatch(/wait a minute/i);
    expect(friendlyAuthError({ code: "SOMETHING_ELSE", message: "boom" }, "resend")).toMatch(/couldn't send a new link/i);
  });

  it("words expired links for the screen they appear on", () => {
    expect(friendlyAuthError({ code: "INVALID_TOKEN" }, "reset")).toMatch(/reset link/i);
    expect(verifyLinkErrorMessage("TOKEN_EXPIRED")).toMatch(/expired/);
    expect(verifyLinkErrorMessage("INVALID_TOKEN")).toMatch(/isn't valid/);
    expect(verifyLinkErrorMessage(null)).toBeNull();
    expect(verifyLinkErrorMessage("<script>")).toBeNull();
  });
});

describe("redirect targets", () => {
  it("allows only same-site paths", () => {
    expect(safeNext("/orgs/1")).toBe("/orgs/1");
    expect(safeNext("//evil.example")).toBeNull();
    expect(safeNext("/\\evil.example")).toBeNull();
    expect(safeNext("https://evil.example")).toBeNull();
    expect(safeNext(null)).toBeNull();
  });

  it("sends verification links through /sign-in, which forwards signed-in users", () => {
    expect(verificationCallbackURL(null)).toBe("/sign-in?next=%2Forgs");
    expect(verificationCallbackURL("/orgs/abc/setup")).toBe("/sign-in?next=%2Forgs%2Fabc%2Fsetup");
    expect(verificationCallbackURL("https://evil.example")).toBe("/sign-in?next=%2Forgs");
  });
});
