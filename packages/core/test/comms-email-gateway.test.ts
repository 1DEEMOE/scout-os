import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, contacts, suppressionList, withTenant } from "@wos/db";
import { ConsoleMailSender, MailBlocked, createOrg, recordCommunicationConsent, sendCustomerMail, sendPlatformMail, setMailSenderForTests } from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

let a: string, b: string, box: ConsoleMailSender;
const UNSUB = { "List-Unsubscribe": "<https://x.test/u>" };
beforeEach(async () => {
  delete process.env.WOS_FLAG_COMPLIANCE_RECEIPT;
  await resetDb(); box = new ConsoleMailSender(); setMailSenderForTests(box);
  await seedUser("o1", "o1@example.test"); await seedUser("o2", "o2@example.test");
  a = (await createOrg({ actorUserId: "o1", name: "A Co" })).orgId; b = (await createOrg({ actorUserId: "o2", name: "B Co" })).orgId;
});
afterAll(async () => { await closePool(); });
const suppress = (org: string, v: string) => withTenant(org, (t) => t.insert(suppressionList).values({ tenantId: org, channel: "email", value: v, reason: "opt_out", addedBy: "test" }));
const relate = (org: string, email: string) => withTenant(org, (t) => t.insert(contacts).values({ tenantId: org, name: "Known", email, source: "manual" }));
const send = (org: string, to: string, purpose: Parameters<typeof sendCustomerMail>[2] = "customer_requested", headers?: Record<string, string>) =>
  withTenant(org, (t) => sendCustomerMail(t, org, purpose, { to, subject: "s", text: "t", ...(headers ? { headers } : {}) }));

describe("customer mail gateway (no feature flag involved)", () => {
  it("blocks a suppressed address and sends nothing", async () => {
    await suppress(a, "pat@example.com");
    await expect(send(a, "pat@example.com")).rejects.toMatchObject({ reason: "suppressed" });
    expect(box.sent).toHaveLength(0);
  });
  it("blocks case variants and display-name forms", async () => {
    await suppress(a, "pat@example.com");
    await expect(send(a, "PAT@Example.COM")).rejects.toBeInstanceOf(MailBlocked);
    await expect(send(a, "Pat <Pat@example.com>")).rejects.toBeInstanceOf(MailBlocked);
    expect(box.sent).toHaveLength(0);
  });
  it("is tenant-isolated: A's suppression does not block B, and B cannot see A's rows", async () => {
    await suppress(a, "pat@example.com");
    await relate(b, "pat@example.com");
    await send(b, "pat@example.com");
    expect(box.sent).toHaveLength(1);
  });
  it("rejects invalid recipients, header injection and unknown purposes", async () => {
    await expect(send(a, "not-an-email")).rejects.toMatchObject({ reason: "invalid_recipient" });
    await expect(send(a, "x@y.com\r\nBcc: z@y.com")).rejects.toMatchObject({ reason: "invalid_recipient" });
    await expect(send(a, "x@y.com", "transactional" as never)).rejects.toMatchObject({ reason: "unknown_purpose" });
    expect(box.sent).toHaveLength(0);
  });
  it("commercial purposes need an unsubscribe header; a service purpose is not a marketing relabel", async () => {
    for (const p of ["marketing", "sales_followup", "review_request"] as const) await expect(send(a, "x@y.com", p)).rejects.toMatchObject({ reason: "unsubscribe_required" });
    await expect(send(a, "x@y.com", "marketing", UNSUB)).rejects.toMatchObject({ reason: "no_consent" });   // an unsubscribe header is NOT consent
    await recordCommunicationConsent({ actorUserId: "o1", orgId: a, channel: "email", contact: "x@y.com", purpose: "marketing", evidence: "ticked the box on the form" });
    await send(a, "x@y.com", "marketing", UNSUB);
    expect(box.sent).toHaveLength(1);
  });
});

describe("platform mail purposes", () => {
  it("only enumerated platform purposes; marketing is not representable", async () => {
    await expect(sendPlatformMail("marketing" as never, { to: "u@example.com", subject: "s", text: "t" })).rejects.toMatchObject({ reason: "unknown_purpose" });
    await expect(sendPlatformMail("authentication", { to: "stranger@example.com", subject: "s", text: "t" })).rejects.toMatchObject({ reason: "relationship_unverified" });
    await sendPlatformMail("authentication", { to: "O1@example.test", subject: "s", text: "t" }); // an existing account, any case
    expect(box.sent).toHaveLength(1);
  });
});

describe("static boundary: nothing outside mail/ calls the provider", () => {
  it("getMailSender() is only used for .mock reads outside src/mail", () => {
    const roots = [join(__dirname, "../src"), join(__dirname, "../../../apps/web/src")];
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(f)) files.push(p); } };
    roots.forEach(walk);
    const offenders = files.filter((f) => !/\/src\/mail\//.test(f) && /getMailSender\(\)(?!\.mock\b)/.test(readFileSync(f, "utf8").replace(/export \{[^}]*\}/g, "").replace(/import \{[^}]*\} from[^\n]*/g, "")));
    expect(offenders).toEqual([]);
  });
});
