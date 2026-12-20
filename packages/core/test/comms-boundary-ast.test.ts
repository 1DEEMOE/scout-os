import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * AST-level communication boundary (Phase 2). Replaces reliance on regexes: parses every source file in core and web
 * and checks imports, identifier references, call expressions, string literals and call-site arguments.
 * It is a static, in-repo guard. It does not stop hostile code that evades the repository's review, and it cannot see
 * code outside these two source trees (stated limitation).
 */
const ROOT = join(__dirname, "../../..");
const SRC_DIRS = ["packages/core/src", "apps/web/src"].map((d) => join(ROOT, d));

const walk = (d: string, out: string[] = []) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== "node_modules") walk(p, out); } else if (/\.(ts|tsx)$/.test(f)) out.push(p); } return out; };

const inDir = (rel: string, ...prefixes: string[]) => prefixes.some((p) => rel.startsWith(p));
const PROVIDER_SDKS = /^(nodemailer|postmark|twilio|googleapis|@googleapis\/.*|@sendgrid\/.*|resend|mailgun(\.js)?|@aws-sdk\/client-ses.*|@azure\/communication-.*)$/;
const PROVIDER_HOSTS = /api\.twilio\.com|api\.postmarkapp\.com|api\.sendgrid\.com|api\.mailgun\.net|gmail\.googleapis\.com|graph\.microsoft\.com|api\.resend\.com|email\.[a-z0-9-]+\.amazonaws\.com/;
// Files that legitimately speak to a provider. Everything else is a violation.
const PROVIDER_FILES = (rel: string) => inDir(rel, "packages/core/src/mail/", "packages/core/src/integrations/", "packages/core/src/speed/sms.ts", "packages/core/src/speed/sms-registration.ts", "packages/core/src/speed/managed-number.ts" /* number provisioning, no message content */);
const RAW_SENDER_IDS = new Set(["getMailSender", "smsPortForSend", "twilioSmsPort", "mockSmsPort", "PostmarkMailSender", "SmtpMailSender", "SuppressingMailSender"]);
const PROVIDER_METHODS = new Set(["sendDraft", "sendMail"]);
const PURPOSES = new Set(["marketing", "sales_followup", "review_request", "customer_requested", "appointment_update", "service_notification", "authentication", "security_notification", "account_invitation", "administrative_report"]);

export function scan(rel: string, text: string): string[] {
  const v: string[] = [];
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.ES2023, true, rel.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const provider = PROVIDER_FILES(rel);
  const isTestSupport = /\/test\//.test(rel);
  const report = (n: ts.Node, msg: string) => v.push(`${rel}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${msg}`);

  const visit = (n: ts.Node) => {
    // R-SDK: provider SDK imports / requires / dynamic imports
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && PROVIDER_SDKS.test(n.moduleSpecifier.text) && !provider) report(n, `provider SDK import "${n.moduleSpecifier.text}"`);
    if (ts.isCallExpression(n) && ((ts.isIdentifier(n.expression) && n.expression.text === "require") || n.expression.kind === ts.SyntaxKind.ImportKeyword)) {
      const a = n.arguments[0]; if (a && ts.isStringLiteralLike(a) && PROVIDER_SDKS.test(a.text) && !provider) report(n, `provider SDK require/import() "${a.text}"`);
    }
    // R-HOST: provider hostnames in string literals / templates
    if ((ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && PROVIDER_HOSTS.test(n.text) && !provider && !isTestSupport) report(n, `provider host literal`);
    // R-RAW: raw sender identifiers outside provider modules must only be used for a `.mock` read
    if (ts.isIdentifier(n) && RAW_SENDER_IDS.has(n.text) && !provider) {
      const p = n.parent;
      if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p)) { /* import of a name: judged by its uses below */ }
      else {
        const call = ts.isCallExpression(p) && p.expression === n ? p : null;
        const access = call && ts.isPropertyAccessExpression(call.parent) && call.parent.expression === call ? call.parent : null;
        if (!(access && access.name.text === "mock")) report(n, `raw sender "${n.text}" used outside a provider module (only .mock reads are allowed)`);
      }
    }
    // R-METHOD: provider send methods
    if (ts.isPropertyAccessExpression(n) && PROVIDER_METHODS.has(n.name.text) && !provider && !rel.endsWith("packages/core/src/tools/inbox.ts") && !isTestSupport) report(n, `provider method .${n.name.text}`);
    if (ts.isPropertyAccessExpression(n) && n.name.text === "send" && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "drafts" && !provider) report(n, "gmail drafts.send");
    // R-CALLSITE: gateway calls must carry an explicit, known purpose
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const name = n.expression.text;
      if (name === "sendSmsGuarded" && !isTestSupport && !rel.endsWith("speed/sms-registration.ts")) {
        const msg = n.arguments[3];
        const prop = msg && ts.isObjectLiteralExpression(msg) ? msg.properties.find((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "purpose") : undefined;
        if (!prop) report(n, "sendSmsGuarded without a literal purpose");
        else {
          const init = (prop as ts.PropertyAssignment).initializer;
          const lits: string[] = []; const collect = (e: ts.Node) => { if (ts.isStringLiteralLike(e)) lits.push(e.text); else if (ts.isConditionalExpression(e)) { collect(e.whenTrue); collect(e.whenFalse); } else lits.push("<non-literal>"); };
          collect(init);
          if (lits.some((l) => !PURPOSES.has(l))) report(n, `sendSmsGuarded purpose is not a known literal: ${lits.join("|")}`);
        }
      }
      if ((name === "sendCustomerMail" || name === "sendPlatformMail") && !isTestSupport && !rel.includes("/mail/dispatch.ts")) {
        const idx = name === "sendCustomerMail" ? 2 : 0; const a = n.arguments[idx];
        if (!a || !ts.isStringLiteralLike(a) || !PURPOSES.has(a.text)) report(n, `${name} needs a literal known purpose`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return v;
}

describe("AST boundary: ordinary code cannot reach a provider", () => {
  const files = SRC_DIRS.flatMap((d) => walk(d));
  it("scans a meaningful number of files", () => { expect(files.length).toBeGreaterThan(200); });
  it("no violations in the repository", () => {
    const violations = files.flatMap((f) => scan(relative(ROOT, f), readFileSync(f, "utf8")));
    expect(violations).toEqual([]);
  });
  it("self-check: the scanner flags each bypass shape (a silent rule would let these through)", () => {
    const bad: Record<string, string> = {
      "direct send": `import { getMailSender } from "../mail/sender"; getMailSender().send({} as never);`,
      "aliased sender": `const s = getMailSender(); s.send({} as never);`,
      "sms port": `smsPortForSend().send({} as never);`,
      "twilio ctor": `const p = twilioSmsPort({} as never, "+1");`,
      "sdk import": `import nodemailer from "nodemailer";`,
      "dynamic sdk": `const m = await import("postmark");`,
      "provider host": `fetch("https://api.twilio.com/2010-04-01/Accounts/x/Messages.json");`,
      "sendgrid host": "const u = `https://api.sendgrid.com/v3/mail/send`;",
      "gmail draft": `api.users.drafts.send({});`,
      "sendDraft": `provider.sendDraft("x");`,
      "no purpose": `sendSmsGuarded(tx, t, undefined, { to: "x", body: "y", idempotencyKey: "k" });`,
      "bad purpose": `sendSmsGuarded(tx, t, undefined, { to: "x", body: "y", idempotencyKey: "k", purpose: "transactional" });`,
      "variable purpose": `sendSmsGuarded(tx, t, undefined, { to: "x", body: "y", idempotencyKey: "k", purpose: p });`,
      "mail bad purpose": `sendCustomerMail(tx, t, "transactional", {} as never);`,
      "platform dynamic purpose": `sendPlatformMail(purposeFromUser, {} as never);`,
    };
    for (const [label, code] of Object.entries(bad)) expect(scan("packages/core/src/outreach/evil.ts", code), label).not.toEqual([]);
    expect(scan("apps/web/src/server/evil.ts", `import { getMailSender } from "@wos/core"; getMailSender().send({} as never);`)).not.toEqual([]);
  });
  it("self-check: legitimate shapes pass", () => {
    const ok = [
      `const m = getMailSender().mock;`,
      `sendSmsGuarded(tx, t, undefined, { to: "x", body: "y", idempotencyKey: "k", purpose: a ? "customer_requested" : "sales_followup" });`,
      `sendCustomerMail(tx, t, "review_request", {} as never);`,
      `sendPlatformMail("authentication", {} as never);`,
    ];
    for (const code of ok) expect(scan("packages/core/src/reviews/x.ts", code), code).toEqual([]);
  });
});
