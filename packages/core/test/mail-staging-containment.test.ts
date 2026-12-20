import { readdirSync, readFileSync, statSync } from "node:fs";
import net from "node:net";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isSingleMailbox, parseRecipientAllowList, recipientPermitted } from "../src/mail/allowlist";
import { allowedRecipientsOnly, type OutboundMail } from "../src/mail/sender";
import { SmtpMailSender } from "../src/mail/smtp";
import { parseAllowList } from "../../../apps/web/src/server/staging-forbidden";

/** A controlled local SMTP server (no external network). Modes simulate a healthy provider and the failures a real one produces. */
type Mode = "accept" | "reject_rcpt" | "drop_after_mail" | "hang" | "busy_421" | "tempfail_data";
function smtpStub(mode: Mode) {
  const rcpts: string[] = []; let connections = 0; let messages = 0;
  const server = net.createServer((sock) => {
    connections++;
    sock.on("error", () => undefined);
    if (mode === "hang") return;                                   // accepts the TCP connection, never speaks
    if (mode === "busy_421") { sock.end("421 4.3.2 Service not available, closing channel\r\n"); return; }
    sock.write("220 stub ESMTP\r\n");
    let inData = false; let buf = "";
    sock.on("data", (d) => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) { if (line === ".") { inData = false; if (mode === "tempfail_data") sock.write("451 4.3.0 Temporary failure, try later\r\n"); else { messages++; sock.write("250 2.0.0 queued as STUB1\r\n"); } } continue; }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO" || cmd === "HELO") sock.write("250-stub\r\n250 8BITMIME\r\n");
        else if (cmd === "MAIL") { if (mode === "drop_after_mail") { sock.destroy(); return; } sock.write("250 2.1.0 ok\r\n"); }
        else if (cmd === "RCPT") { rcpts.push(line.slice(8).replace(/[<>]/g, "").trim().toLowerCase()); sock.write(mode === "reject_rcpt" ? "550 5.1.1 mailbox unavailable\r\n" : "250 2.1.5 ok\r\n"); }
        else if (cmd === "DATA") { inData = true; sock.write("354 go\r\n"); }
        else if (cmd === "QUIT") { sock.end("221 bye\r\n"); }
        else if (cmd === "RSET" || cmd === "NOOP") sock.write("250 ok\r\n");
        else sock.write("502 5.5.2 unrecognized\r\n");
      }
    });
  });
  return new Promise<{ url: string; rcpts: string[]; stats: () => { connections: number; messages: number }; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({ url: `smtp://u:p@127.0.0.1:${port}`, rcpts, stats: () => ({ connections, messages }), close: () => new Promise((r) => { server.close(() => r()); (server as net.Server & { closeAllConnections?: () => void }).closeAllConnections?.(); }) });
    });
  });
}

const open: { close: () => Promise<void> }[] = [];
afterEach(async () => { while (open.length) await open.pop()!.close(); });
const mail = (to: string, extra: Partial<OutboundMail> = {}): OutboundMail => ({ to, subject: "Verify your email", text: "link", ...extra });
async function chain(mode: Mode, allow: string | undefined, envExtra: Record<string, string> = {}) {
  const stub = await smtpStub(mode); open.push(stub);
  const env = { SMTP_URL: stub.url, MAIL_FROM: "Nodwright <noreply@nodwright.test>", SMTP_TIMEOUT_MS: "1500", WOS_DEPLOY_ENV: "staging", ...(allow === undefined ? {} : { WOS_MAIL_ALLOWED_RECIPIENTS: allow }), ...envExtra };
  return { stub, env, sender: allowedRecipientsOnly(SmtpMailSender.fromEnv(env)!, env) };
}

describe("allow-list syntax (review P0): single mailboxes only, in the mail layer and in the web boundary", () => {
  const BAD = ["@x.com", "*@x.com", "x.com", "a@x", "Name <a@x.com>", "<a@x.com>", "a@x.com;b@x.com", "a@x.com b@x.com", "\"a b\"@x.com", "a@x.com,", ",a@x.com", "a@@x.com", "a@x.com\nb@x.com", "a@x.com\r\nBcc: z@y.com", "a b@x.com", "a@-x.com"];
  it("rejects every multi-recipient, wildcard, domain-only and header-injection shape", () => {
    for (const b of BAD) { expect(parseRecipientAllowList(b).invalid.length, JSON.stringify(b)).toBeGreaterThan(0); expect(isSingleMailbox(b), JSON.stringify(b)).toBe(false); }
    expect(parseRecipientAllowList("Owner@Example.com, second.user+tag@sub.example.co")).toEqual({ configured: true, list: ["owner@example.com", "second.user+tag@sub.example.co"], invalid: [] });
    expect(parseRecipientAllowList(undefined).configured).toBe(false);
    expect(parseRecipientAllowList("   ")).toEqual({ configured: true, list: [], invalid: [] });
  });
  it("the mail layer and the web boundary agree on every case", () => {
    for (const c of [...BAD, "a@x.com", "A@X.com, b@y.org", "", "  ", "a@x.com,b@y.org,c@z.net", Array.from({ length: 11 }, (_, i) => `u${i}@x.com`).join(",")]) {
      const core = parseRecipientAllowList(c); const web = parseAllowList(c);
      expect(core.invalid.length > 0, JSON.stringify(c)).toBe(web.invalid.length > 0);
      expect(core.list, JSON.stringify(c)).toEqual(web.list);
    }
  });
  it("ONE bad entry empties the whole list: nobody receives mail, not even the valid entry", () => {
    const env = { WOS_MAIL_ALLOWED_RECIPIENTS: "owner@example.com, *@example.com" };
    expect(recipientPermitted("owner@example.com", env)).toBe(false);
    expect(recipientPermitted("anyone@example.com", env)).toBe(false);
  });
  it("on staging an UNSET list means nobody; outside staging unset changes nothing; the recipient must itself be one plain mailbox", () => {
    expect(recipientPermitted("a@x.com", { WOS_DEPLOY_ENV: "staging" })).toBe(false);
    expect(recipientPermitted("a@x.com", { WOS_DEPLOY_ENV: " Staging " })).toBe(false);
    expect(recipientPermitted("a@x.com", {})).toBe(true);
    expect(recipientPermitted("Owner <owner@example.com>", { WOS_MAIL_ALLOWED_RECIPIENTS: "owner@example.com" })).toBe(false);
    expect(recipientPermitted(" owner@example.com", { WOS_MAIL_ALLOWED_RECIPIENTS: "owner@example.com" })).toBe(false);
  });
});

describe("real SMTP client against a controlled local server (review P0: provider behaviour)", () => {
  it("delivers one allow-listed message: exactly one RCPT, to the owner", async () => {
    const { stub, sender } = await chain("accept", "owner@example.com", { WOS_DEPLOY_ENV: "production" });   // the stub speaks no TLS, so STARTTLS enforcement (staging only) is switched off here and tested separately below
    const r = await sender.send(mail("Owner@Example.com"));
    expect(r.id).toBeTruthy();
    expect(stub.rcpts).toEqual(["owner@example.com"]);
    expect(stub.stats().messages).toBe(1);
  });
  it("an unlisted recipient never reaches the provider: the server sees ZERO connections", async () => {
    const { stub, sender } = await chain("accept", "owner@example.com");
    for (const m of [mail("customer@example.com"), mail("owner@example.com,customer@example.com"), mail("Owner <owner@example.com>"), mail("owner@example.com", { headers: { Bcc: "customer@example.com" } }), mail("owner@example.com", { headers: { "Reply-To": "customer@example.com" } }), mail("owner@example.com", { headers: { Cc: "customer@example.com" } }), mail("owner@example.com", { headers: { "Resent-To": "customer@example.com" } })])
      await expect(sender.send(m)).rejects.toThrow(/recipient_not_allowlisted/);
    expect(stub.stats()).toEqual({ connections: 0, messages: 0 });
    expect(stub.rcpts).toEqual([]);
  });
  it("a staging process with SMTP configured but NO list, or an invalid list, delivers to nobody (zero connections)", async () => {
    for (const allow of [undefined, "", "*@example.com", "owner@example.com;x@y.com"]) {
      const { stub, sender } = await chain("accept", allow);
      await expect(sender.send(mail("owner@example.com")), String(allow)).rejects.toThrow(/recipient_not_allowlisted/);
      expect(stub.stats().connections, String(allow)).toBe(0);
    }
  });
  it("provider failures surface as errors, send nothing extra, and do not hang: recipient refused (550), dropped connection, busy (421), temporary failure after DATA (451), no greeting (timeout)", async () => {
    for (const mode of ["reject_rcpt", "drop_after_mail", "busy_421", "tempfail_data", "hang"] as Mode[]) {
      const { stub, sender } = await chain(mode, "owner@example.com");
      const t0 = Date.now();
      await expect(sender.send(mail("owner@example.com")), mode).rejects.toThrow();
      expect(Date.now() - t0, mode).toBeLessThan(8000);                       // bounded by SMTP_TIMEOUT_MS, never the 2-minute library default
      expect(stub.stats().messages, mode).toBe(0);                            // nothing was accepted
      expect(stub.rcpts.every((r) => r === "owner@example.com"), mode).toBe(true);   // and the provider was never offered another address
    }
  }, 60_000);
  it("the failure is not retried by the sender, so one send is one attempt", async () => {
    const { stub, sender } = await chain("busy_421", "owner@example.com");
    await expect(sender.send(mail("owner@example.com"))).rejects.toThrow();
    expect(stub.stats().connections).toBe(1);
  });
  it("STARTTLS is mandatory on staging: a provider that offers no TLS is refused and nothing is sent in clear text", async () => {
    const { stub, sender } = await chain("accept", "owner@example.com");           // the stub advertises no STARTTLS
    await expect(sender.send(mail("owner@example.com"))).rejects.toThrow();
    expect(stub.stats().messages).toBe(0);
  });
});

describe("audit: provider construction and delivery paths (review P0)", () => {
  const root = new URL("../../..", import.meta.url).pathname;
  const files: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { if (["node_modules", ".next", "dist", ".turbo"].includes(n)) continue; const p = join(d, n); const st = statSync(p); if (st.isDirectory()) walk(p); else if (/\.(ts|tsx|mjs|js)$/.test(n) && !/\.d\.ts$/.test(n)) files.push(p); } };
  for (const d of ["packages", "apps"]) walk(join(root, d));
  const prod = files.filter((f) => !/\/(test|tests|e2e|__tests__)\//.test(f) && !/\.(test|spec)\./.test(f));
  const hits = (re: RegExp) => prod.filter((f) => re.test(readFileSync(f, "utf8"))).map((f) => relative(root, f)).sort();

  it("only packages/core/src/mail/{smtp,postmark,sender}.ts construct or call an email provider", () => {
    expect(hits(/createTransport\(|from "nodemailer"|api\.postmarkapp\.com|new SmtpMailSender\(|new PostmarkMailSender\(/)).toEqual(["packages/core/src/mail/postmark.ts", "packages/core/src/mail/sender.ts", "packages/core/src/mail/smtp.ts"].filter((f) => hits(/createTransport\(|from "nodemailer"|api\.postmarkapp\.com|new SmtpMailSender\(|new PostmarkMailSender\(/).includes(f)));
    for (const f of hits(/createTransport\(|from "nodemailer"|api\.postmarkapp\.com|new SmtpMailSender\(|new PostmarkMailSender\(/)) expect(f).toMatch(/^packages\/core\/src\/mail\/(smtp|postmark|sender)\.ts$/);
  });
  it("the sender is obtained only through getMailSender(), and that function always wraps a real provider in the allow-list guard", () => {
    const sender = readFileSync(join(root, "packages/core/src/mail/sender.ts"), "utf8");
    expect(sender).toMatch(/return base \? allowedRecipientsOnly\(new SuppressingMailSender\(base, lazyPlatformSuppressionStore\(\)\)\) : new ConsoleMailSender\(\)/);
    expect(sender).toMatch(/WOS_MOCK_MODE === "1"\) return new ConsoleMailSender\(\)/);
    for (const f of hits(/\.send\(\s*(mail|message|m)\b/)) expect(f, f).toMatch(/^packages\/core\/src\/mail\//);
  });
  it("every caller that can reach a provider goes through dispatch.ts (sendPlatformMail / sendCustomerMail) or getMailSender", () => {
    for (const f of hits(/getMailSender\(\)/)) expect(f, f).toMatch(/^packages\/core\/src\/(mail\/(sender|dispatch|platform-suppression)|org\/service|tools\/jobs)\.ts$/);
  });
});
