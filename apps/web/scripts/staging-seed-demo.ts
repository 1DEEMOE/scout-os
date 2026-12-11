// Nodwright STAGING demonstration data. Additive and non-destructive: it only INSERTS clearly labelled synthetic rows into ONE workspace you name.
//
//   cd apps/web
//   STAGING_SEED_CONFIRM=I-UNDERSTAND-THIS-ADDS-SYNTHETIC-DATA SEED_ORG_ID=<workspace id> DATABASE_URL=<app_user url> npx tsx scripts/staging-seed-demo.ts
//   (add SEED_ACTOR_EMAIL=<owner email> if the workspace has more than one owner)
//
// What it will NOT do: truncate or delete anything, create accounts or passwords, send or schedule any message, call any provider, touch another
// workspace, or run unless every guard below passes. Every record is labelled "Synthetic" and uses example.test addresses.
// It uses the app's own service layer as the real workspace owner, so authorization, row-level tenant isolation and audit logging all apply.
// Re-running is safe: each step checks a marker or a natural key first.
import { and, closePool, contacts, eq, invoices, memoryRecords, organizationMembers, organizations, users, withTenant } from "@wos/db";
import { createDeal, createJob, prepareEstimate, saveAcquisitionDraft, scheduleJob } from "@wos/core";

const die = (m: string): never => { console.error(`REFUSED: ${m}\nNothing was changed.`); process.exit(2); };
const CONFIRM = "I-UNDERSTAND-THIS-ADDS-SYNTHETIC-DATA";
if (process.env.STAGING_SEED_CONFIRM !== CONFIRM) die(`set STAGING_SEED_CONFIRM=${CONFIRM}`);
const orgId = process.env.SEED_ORG_ID ?? "";
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(orgId)) die("SEED_ORG_ID must be the workspace id (the UUID in the workspace URL)");
const dbUrl = process.env.DATABASE_URL ?? "";
if (!dbUrl) die("DATABASE_URL is required (the restricted app_user connection string)");
if (/wos_owner|postgres:\/\/postgres[:@]/.test(dbUrl)) die("use the restricted app_user connection string, never an owner or admin login");
if (process.env.NODE_ENV === "production" && process.env.WOS_ALLOW_SEED_IN_PRODUCTION !== undefined) die("production flag present");

const TAG = "staging-demo:";
const synthetic = (s: string) => `Synthetic: ${s}`;
const report: string[] = [];
const skipped: string[] = [];

// Guard 1: the workspace must exist, be named as a staging/synthetic workspace, and have a clear owner.
const org = await withTenant(orgId, async (tx) => (await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId)).limit(1))[0]);
if (!org) die("workspace not found (or not visible to this connection)");
if (!/\((staging|synthetic)\)/i.test(org!.name)) die(`the workspace name "${org!.name}" must contain "(staging)" or "(synthetic)" so real workspaces can never be seeded. Rename it in Settings first.`);
const owners = await withTenant(orgId, async (tx) => tx.select({ userId: organizationMembers.userId }).from(organizationMembers).where(and(eq(organizationMembers.tenantId, orgId), eq(organizationMembers.role, "owner"))));
if (owners.length === 0) die("the workspace has no owner member");
let actorUserId = owners[0]!.userId;
if (owners.length > 1) {
  const email = (process.env.SEED_ACTOR_EMAIL ?? "").trim().toLowerCase();
  if (!email) die("the workspace has several owners: set SEED_ACTOR_EMAIL to the one that should perform the seed");
  const ownerIds = new Set(owners.map((o) => o.userId));
  const match = (await withTenant(orgId, async (tx) => tx.select({ id: users.id, email: users.email }).from(users))).find((u) => ownerIds.has(u.id) && u.email.toLowerCase() === email);
  if (!match) die("SEED_ACTOR_EMAIL is not an owner of this workspace");
  actorUserId = match!.id;
}

// Guard 2: never mix synthetic rows into a workspace that already holds real-looking customers.
const hasMarker = async (key: string) => withTenant(orgId, async (tx) => (await tx.select({ id: memoryRecords.id }).from(memoryRecords).where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, TAG + key))).limit(1)).length > 0);
const setMarker = async (key: string) => withTenant(orgId, async (tx) => { await tx.insert(memoryRecords).values({ tenantId: orgId, layer: "org", scopeRef: TAG + key, content: JSON.stringify({ synthetic: true, at: new Date().toISOString() }), trust: "user", createdByUser: actorUserId }); });
const real = (await withTenant(orgId, async (tx) => tx.select({ email: contacts.email }).from(contacts))).filter((c) => c.email && !c.email.endsWith("@example.test")).length;
if (real > 0 && !(await hasMarker("contacts"))) die(`this workspace already has ${real} contact(s) that are not example.test addresses; the demo data will not be mixed with them`);

// 1. Acquisition setup draft. (A business profile is NOT seeded: this build only accepts the "roofing" vertical, so any profile would misdescribe your business.)
skipped.push("business profile: this build's profile only supports the roofing vertical, so none is invented; set yours in the app");
if (!(await hasMarker("draft"))) {
  await saveAcquisitionDraft({ actorUserId, orgId, step: 1, answers: { businessName: "Synthetic Auto Glass Example", description: "SYNTHETIC draft for the preview. Review and replace with your own.", services: "Windshield replacement; chip repair", website: "", area: { mode: "radius", radiusMiles: 25 }, idealCustomers: "Drivers and small fleets", objectives: [], exclusions: "" } }).then(
    async () => { await setMarker("draft"); report.push("acquisition setup draft (saved as a DRAFT only; it is not activated and no plan is reviewed for you)"); },
    (e) => skipped.push(`acquisition draft: ${String(e?.message ?? e).slice(0, 120)}`));
}

// 2. Customers.
const people = [
  { name: "Synthetic Customer A", email: "a@example.test", phone: "+14045550101", company: null as string | null },
  { name: "Synthetic Customer B", email: "b@example.test", phone: "+14045550102", company: null },
  { name: "Synthetic Customer C", email: "c@example.test", phone: null, company: null },
  { name: "Synthetic Property Group", email: "office@example.test", phone: "+14045550104", company: "Synthetic Property Group LLC" },
  { name: "Synthetic Dental Office", email: "frontdesk@example.test", phone: null, company: "Synthetic Dental Office" },
];
const ids: Record<string, string> = {};
await withTenant(orgId, async (tx) => {
  for (const p of people) {
    const found = (await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, p.email)).limit(1))[0];
    if (found) { ids[p.email] = found.id; continue; }
    const [r] = await tx.insert(contacts).values({ tenantId: orgId, name: p.name, email: p.email, phone: p.phone, company: p.company, source: "manual" }).returning({ id: contacts.id });
    ids[p.email] = r!.id; report.push(`customer ${p.name}`);
  }
});
if (!(await hasMarker("contacts"))) await setMarker("contacts");

// 3. Open deals (quotes in the pipeline).
if (!(await hasMarker("deals"))) {
  const deals = [
    { email: "office@example.test", name: synthetic("maintenance agreement, 6 buildings"), amountCents: 1_840_000, stage: "negotiation" as const },
    { email: "frontdesk@example.test", name: synthetic("rooftop unit replacement"), amountCents: 960_000, stage: "quote_sent" as const },
    { email: "a@example.test", name: synthetic("system upgrade"), amountCents: 1_250_000, stage: "qualified" as const },
  ];
  for (const d of deals) { await createDeal({ actorUserId, orgId, contactId: ids[d.email]!, name: d.name, amountCents: d.amountCents, stage: d.stage }); report.push(`deal ${d.name}`); }
  await setMarker("deals");
}

// 4. Jobs: only if the workspace's industry already has a jobs pack (chosen in the app's first-run). Nothing is sent to the customers.
if (!(await hasMarker("jobs"))) {
  const when = new Date(Date.now() + 2 * 86_400_000); when.setHours(10, 0, 0, 0);
  const date = when.toISOString().slice(0, 10);
  try {
    const { jobId } = await createJob({ actorUserId, orgId, customerName: "Synthetic Customer A", customerEmail: "a@example.test", answers: { visit_kind: "repair", system_type: "central_ac", issue: "Not cooling", property_type: "house", systems_count: 1, preferred_date: date, after_hours: false } as never });
    await prepareEstimate({ actorUserId, orgId, jobId });
    await scheduleJob({ actorUserId, orgId, jobId, scheduledFor: when });
    report.push("job for Synthetic Customer A (estimate prepared, scheduled; nothing sent)");
    await setMarker("jobs");
  } catch (e) { skipped.push(`jobs: ${String((e as Error).message).slice(0, 140)} (choose an industry that has a jobs pack, for example HVAC, in the app's first-run, then re-run)`); }
}

// 5. Invoices (status and amount due only, provider "fake": nothing is charged or sent).
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const inv = [
  { externalId: "syn_inv_1", number: "SYN-1001", customerName: "Synthetic Property Group", customerEmail: "office@example.test", status: "open" as const, amountDueCents: 482_500, dueDate: day(-18) },
  { externalId: "syn_inv_2", number: "SYN-1002", customerName: "Synthetic Dental Office", customerEmail: "frontdesk@example.test", status: "open" as const, amountDueCents: 129_900, dueDate: day(-4) },
  { externalId: "syn_inv_3", number: "SYN-1003", customerName: "Synthetic Customer A", customerEmail: "a@example.test", status: "open" as const, amountDueCents: 64_000, dueDate: day(12) },
  { externalId: "syn_inv_4", number: "SYN-1004", customerName: "Synthetic Customer B", customerEmail: "b@example.test", status: "paid" as const, amountDueCents: 0, dueDate: day(-30) },
];
await withTenant(orgId, async (tx) => {
  for (const i of inv) {
    const there = (await tx.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.provider, "fake"), eq(invoices.externalId, i.externalId))).limit(1))[0];
    if (there) continue;
    await tx.insert(invoices).values({ tenantId: orgId, provider: "fake", currency: "usd", contactId: ids[i.customerEmail] ?? null, ...i }); report.push(`invoice ${i.number}`);
  }
});

skipped.push("opportunities, research evidence, recommended actions, simulated acquisition drafts, financial outcomes and Revenue Intelligence: these need the discovery tables (migrations 0056 to 0059), which are not applied, so nothing was invented for them");
console.log(`Workspace "${org!.name}": ${report.length} new synthetic item(s).`);
for (const r of report) console.log("  + " + r);
for (const s of skipped) console.log("  - skipped: " + s);
console.log("Finished. Nothing was deleted, truncated, sent or charged.");
await closePool();
