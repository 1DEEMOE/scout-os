import { and, closePool, contacts, conversations, emailIdentities, eq, integrationConnections, invoices, memoryRecords, messages, withTenant } from "@wos/db";
import { MockLedger, ModelRouter, ToolRegistry, UnconfiguredProvider, addSuppression, assignCrew, chooseIndustry, configureEngine, configureReviewLink, confirmJobsPricing, createAgent, createDeal, createJob, createOrg, createTask, importProspects, inviteMember, loadScoutDemo, mockTools, operatorSetPlan, prepareEstimate, reviewBusinessProfile, runEngineScan, runTask, saveBusinessProfile, saveEngineConfig, scheduleJob, scoutTools, setFeatureFlag, stopBoss, uploadStormReports } from "@wos/core";
import { getAuth } from "../src/server/auth";
import { seedMorningBriefing } from "./briefing-seed";
import { ownerQuery, resetDb } from "../../../packages/db/test/helpers";

const PASSWORD = "e2e-password-12345";

// Empty the e2e database (owner role; TRUNCATE ignores RLS).
process.env.DATABASE_URL_OWNER = process.env.E2E_OWNER_DATABASE_URL ?? process.env.DATABASE_URL_OWNER ?? "postgres://wos_owner:owner_dev_pw@localhost:5432/wos_e2e";
await resetDb();

const auth = getAuth();
const ownerUser = await auth.api.signUpEmail({ body: { name: "Olivia Owner", email: "owner@e2e.test", password: PASSWORD } });
await auth.api.signUpEmail({ body: { name: "Victor Viewer", email: "viewer@e2e.test", password: PASSWORD } });
// A second owner (tier 4 needs a different owner to confirm) and a member who asks for the work
// (whoever asks can't approve their own request while another manager exists).
await auth.api.signUpEmail({ body: { name: "Omar Owner", email: "owner2@e2e.test", password: PASSWORD } });
const member = await auth.api.signUpEmail({ body: { name: "Sam Lee", email: "sam@e2e.test", password: PASSWORD } });
// MOCK platform operator, and only when this process is in mock mode.
// owner@e2e.test is a normal demo owner and is never made a platform admin.
if (process.env.WOS_MOCK_MODE === "1") {
  await auth.api.signUpEmail({ body: { name: "MOCK Platform Admin", email: "mock-admin@e2e.test", password: PASSWORD } });
  await ownerQuery("UPDATE users SET email_verified = true WHERE email = 'mock-admin@e2e.test'");
}
const userId = ownerUser.user.id;
const samId = member.user.id;

configureEngine({ router: new ModelRouter([new UnconfiguredProvider()], "none"), tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()) });
const { orgId } = await createOrg({ actorUserId: userId, name: "E2E Bookkeeping (synthetic)" });
await inviteMember({ actorUserId: userId, orgId, email: "viewer@e2e.test", role: "viewer" });
await inviteMember({ actorUserId: userId, orgId, email: "owner2@e2e.test", role: "owner" });
await inviteMember({ actorUserId: userId, orgId, email: "sam@e2e.test", role: "member" });
await createAgent({ actorUserId: userId, orgId, spec: { kind: "inbox", displayName: "Inbox assistant", instructions: "MOCK", tools: [
  { name: "mock.send_email", maxTier: 2 }, { name: "mock.delete_contact", maxTier: 4 }] } });

// Direct plans: deterministic regardless of which process runs the task.
const email = await createTask({ actorUserId: samId, orgId, intent: "Email the client about their invoice",
  direct: { agentKind: "inbox", steps: [{ tool: "mock.send_email", args: { to: "client@customer.test", subject: "Your invoice", body: "Attached." } }] } });
const del = await createTask({ actorUserId: samId, orgId, intent: "Delete the duplicate contact",
  direct: { agentKind: "inbox", steps: [{ tool: "mock.delete_contact", args: { contactId: "c_duplicate" } }] } });
// One the owner asked for themselves: they must not be offered Approve on it.
const own = await createTask({ actorUserId: userId, orgId, intent: "Email the bank about the new account",
  direct: { agentKind: "inbox", steps: [{ tool: "mock.send_email", args: { to: "bank@example.test", subject: "New account", body: "Hello." } }] } });
await runTask(orgId, email.taskId);
await runTask(orgId, del.taskId);
await runTask(orgId, own.taskId);

// A second org on Pro with labelled DEMO data for the Scout pages.
const scout = await createOrg({ actorUserId: userId, name: "E2E Roofing (synthetic)" });
await inviteMember({ actorUserId: userId, orgId: scout.orgId, email: "sam@e2e.test", role: "member" });
await inviteMember({ actorUserId: userId, orgId: scout.orgId, email: "viewer@e2e.test", role: "viewer" });
await operatorSetPlan(scout.orgId, "scout_pro", "e2e seed");
await loadScoutDemo({ actorUserId: userId, orgId: scout.orgId });
// Lead Engine on for the roofing org: territory map and onboarding e2e run
// against the DEMO storm signals and prospects loaded above.
await setFeatureFlag({ actorUserId: userId, orgId: scout.orgId, flag: "lead_engine", enabled: true });
await setFeatureFlag({ actorUserId: userId, orgId: scout.orgId, flag: "territory_map", enabled: true });
await saveEngineConfig({ actorUserId: userId, orgId: scout.orgId, packId: "roofing", enabledSources: ["storms"], seasonality: true });
// A real, generated morning briefing for the roofing org (Today leads with it).
await seedMorningBriefing({ actorUserId: userId, orgId: scout.orgId, timezone: "America/Chicago" });
// A third org: a REAL engine scan over synthetic inputs (no DEMO rows), so the Lead Finder shows
// engine-produced intelligence. 30 prospects exercise pagination; one is suppressed.
const intel = await createOrg({ actorUserId: userId, name: "E2E Intelligence (synthetic)" });
await operatorSetPlan(intel.orgId, "scout_pro", "e2e seed");
await setFeatureFlag({ actorUserId: userId, orgId: intel.orgId, flag: "lead_engine", enabled: true });
await saveBusinessProfile({ actorUserId: userId, orgId: intel.orgId, profile: { vertical: "roofing", services: ["Roof inspection"], idealCustomer: "Homeowners", serviceArea: { states: [], counties: [{ state: "TX", county: "Dallas County" }], center: null }, settings: { radiusMiles: 10, lookbackDays: 30, minScore: 30 } } });
await reviewBusinessProfile({ actorUserId: userId, orgId: intel.orgId });
await saveEngineConfig({ actorUserId: userId, orgId: intel.orgId, packId: "roofing", enabledSources: ["storms"], seasonality: true });
const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
await uploadStormReports({ actorUserId: userId, orgId: intel.orgId, reportDay: day, csv: "Time,Size,Location,County,State,Lat,Lon,Comments\n2105,175,2 W Richardson,Dallas,TX,32.95,-96.76,Golf ball size hail. (FWD)\n" });
const rowsCsv = ["name,email,address,city,county,state,zip,lat,lon", ...Array.from({ length: 30 }, (_, n) => `Synthetic Lead ${String(n + 1).padStart(2, "0")},lead${n + 1}@example.test,${n + 1} Elm St,Richardson,Dallas,TX,75080,${(32.96 + n * 0.002).toFixed(4)},-96.74`)].join("\n");
await importProspects({ actorUserId: userId, orgId: intel.orgId, csv: rowsCsv, label: "Synthetic list", usageRights: "Synthetic e2e data.", attest: true });
await addSuppression({ actorUserId: userId, orgId: intel.orgId, email: "lead3@example.test", reason: "opt_out" });
await runEngineScan({ actorUserId: userId, orgId: intel.orgId });
// An empty org on Pro: the empty state with nothing invented.
const empty = await createOrg({ actorUserId: userId, name: "E2E Empty Finder (synthetic)" });
await operatorSetPlan(empty.orgId, "scout_pro", "e2e seed");
// A Pro org whose leads come only from the legacy storm scan, with the Lead Engine left off: the Lead Finder
// must show every one of them as "Not yet evaluated" and never an engine class it did not compute.
const legacy = await createOrg({ actorUserId: userId, name: "E2E Legacy Finder (synthetic)" });
await operatorSetPlan(legacy.orgId, "scout_pro", "e2e seed");
await loadScoutDemo({ actorUserId: userId, orgId: legacy.orgId });
// A fifth org in a supported operational industry (HVAC), with synthetic jobs created through the real services, so jobs, quotes and dispatch have real screens to audit.
// All HVAC prices come from the pack and are labelled "example" by the pack itself.
const ops = await createOrg({ actorUserId: userId, name: "E2E HVAC Operations (synthetic)" });
await operatorSetPlan(ops.orgId, "scout_pro", "e2e seed");
await chooseIndustry({ actorUserId: userId, orgId: ops.orgId, industry: "hvac" });
await confirmJobsPricing({ actorUserId: userId, orgId: ops.orgId });
// Reviews enabled with a synthetic link so the review desk is shown in its enabled state (no requests are fabricated).
await setFeatureFlag({ actorUserId: userId, orgId: ops.orgId, flag: "review_requests", enabled: true });
await configureReviewLink({ actorUserId: userId, orgId: ops.orgId, reviewUrl: "https://example.test/synthetic-review-link" });
const when = new Date(Date.now() + 2 * 86_400_000); when.setHours(10, 0, 0, 0);
const opsJobs: { name: string; answers: Record<string, string | number | boolean> }[] = [
  { name: "Synthetic Customer A", answers: { visit_kind: "repair", system_type: "central_ac", issue: "Not cooling", property_type: "house", systems_count: 1, preferred_date: when.toISOString().slice(0, 10), after_hours: false } },
  { name: "Synthetic Customer B", answers: { visit_kind: "tuneup", system_type: "furnace", property_type: "townhome", systems_count: 2, preferred_date: when.toISOString().slice(0, 10) } },
  { name: "Synthetic Customer C", answers: { visit_kind: "repair", system_type: "heat_pump", issue: "No heat", property_type: "house", systems_count: 1, preferred_date: when.toISOString().slice(0, 10), after_hours: true } },
];
const opsJobIds: string[] = [];
for (const j of opsJobs) { const { jobId } = await createJob({ actorUserId: userId, orgId: ops.orgId, customerName: j.name, customerEmail: `${j.name.split(" ").pop()!.toLowerCase()}@example.test`, answers: j.answers as never }); opsJobIds.push(jobId); await prepareEstimate({ actorUserId: userId, orgId: ops.orgId, jobId }); }
await scheduleJob({ actorUserId: userId, orgId: ops.orgId, jobId: opsJobIds[0]!, scheduledFor: when });

// Populated operational data for the HVAC workspace, so the customer, inbox, invoice and dispatch screens can be seen with real rows.
// Everything is synthetic and labelled so: example.test addresses, "Synthetic" names, fake billing provider, a fake mailbox that never connects anywhere.
await inviteMember({ actorUserId: userId, orgId: ops.orgId, email: "sam@e2e.test", role: "member" });
const ymd = new Date().toISOString().slice(0, 10);
const todayAt = (h: number) => new Date(`${ymd}T${String(h).padStart(2, "0")}:00:00.000Z`);
const person = [
  { name: "Synthetic Customer A", email: "a@example.test", phone: "+14045550101", company: null },
  { name: "Synthetic Customer B", email: "b@example.test", phone: "+14045550102", company: null },
  { name: "Synthetic Customer C", email: "c@example.test", phone: null, company: null },
  { name: "Synthetic Property Group", email: "office@example.test", phone: "+14045550104", company: "Synthetic Property Group LLC" },
  { name: "Synthetic Dental Office", email: "frontdesk@example.test", phone: null, company: "Synthetic Dental Office" },
];
const contactIds: string[] = [];
await withTenant(ops.orgId, async (tx) => {
  for (const p of person) { const [r] = await tx.insert(contacts).values({ tenantId: ops.orgId, name: p.name, email: p.email, phone: p.phone, company: p.company, source: "manual" }).returning({ id: contacts.id }); contactIds.push(r!.id); }
});
await createDeal({ actorUserId: userId, orgId: ops.orgId, contactId: contactIds[3]!, name: "Synthetic: maintenance agreement, 6 buildings", amountCents: 1_840_000, stage: "negotiation" });
await createDeal({ actorUserId: userId, orgId: ops.orgId, contactId: contactIds[4]!, name: "Synthetic: rooftop unit replacement", amountCents: 960_000, stage: "quote_sent" });
await createDeal({ actorUserId: userId, orgId: ops.orgId, contactId: contactIds[0]!, name: "Synthetic: system upgrade", amountCents: 1_250_000, stage: "qualified" });
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
await withTenant(ops.orgId, async (tx) => {
  const inv = [
    { externalId: "syn_inv_1", number: "SYN-1001", customerName: "Synthetic Property Group", customerEmail: "office@example.test", status: "open" as const, amountDueCents: 482_500, dueDate: daysAgo(18) },
    { externalId: "syn_inv_2", number: "SYN-1002", customerName: "Synthetic Dental Office", customerEmail: "frontdesk@example.test", status: "open" as const, amountDueCents: 129_900, dueDate: daysAgo(4) },
    { externalId: "syn_inv_3", number: "SYN-1003", customerName: "Synthetic Customer A", customerEmail: "a@example.test", status: "open" as const, amountDueCents: 64_000, dueDate: inDays(12) },
    { externalId: "syn_inv_4", number: "SYN-1004", customerName: "Synthetic Customer B", customerEmail: "b@example.test", status: "paid" as const, amountDueCents: 0, dueDate: daysAgo(30) },
  ];
  for (const i of inv) await tx.insert(invoices).values({ tenantId: ops.orgId, provider: "fake", currency: "usd", ...i });
  const [conn] = await tx.insert(integrationConnections).values({ tenantId: ops.orgId, provider: "google", accountLabel: "SYNTHETIC mailbox (no real account)", secretRef: "synthetic", secretCiphertext: "synthetic", createdBy: userId }).returning({ id: integrationConnections.id });
  const [ident] = await tx.insert(emailIdentities).values({ tenantId: ops.orgId, integrationConnectionId: conn!.id, address: "service@synthetic.example.test", mode: "draft_only", lastSyncedAt: new Date() }).returning({ id: emailIdentities.id });
  const threads = [
    { subject: "Quote for six rooftop units", category: "lead", summary: "Property group asks for a maintenance quote across six buildings.", draft: "Hello, thank you for reaching out. We would be glad to quote the six buildings. Could you share the unit model numbers and access hours? (Draft saved, not sent.)", mins: 35, body: "Hi, we manage six small office buildings and want a maintenance quote. Who can walk the sites this month?" },
    { subject: "AC not cooling upstairs", category: "client_request", summary: "Customer reports weak cooling on the second floor.", draft: null, mins: 190, body: "The upstairs is warm again. Can someone come Thursday?" },
    { subject: "Invoice SYN-1002 question", category: "billing", summary: "Asks whether the invoice includes the filter change.", draft: null, mins: 1500, body: "Does invoice 1002 include the filter change from last visit?" },
  ] as const;
  for (const [n, t] of threads.entries()) {
    const at = new Date(Date.now() - t.mins * 60_000);
    const [conv] = await tx.insert(conversations).values({ tenantId: ops.orgId, emailIdentityId: ident!.id, subject: t.subject, externalThreadId: `syn_thread_${n}`, category: t.category as never, summary: t.summary, draftBody: t.draft, lastMessageAt: at }).returning({ id: conversations.id });
    await tx.insert(messages).values({ tenantId: ops.orgId, conversationId: conv!.id, direction: "inbound", sender: n === 0 ? "office@example.test" : n === 1 ? "a@example.test" : "frontdesk@example.test", recipients: ["service@synthetic.example.test"], subject: t.subject, body: t.body, externalId: `syn_msg_${n}`, sentAt: at });
  }
});
// Dispatch: three jobs today. One has no crew, one is booked with a crew (ready to dispatch), one is already in progress.
const memberSam = samId;
for (const [idx, hour] of [[0, 9], [1, 11], [2, 14]] as const) await scheduleJob({ actorUserId: userId, orgId: ops.orgId, jobId: opsJobIds[idx]!, scheduledFor: todayAt(hour) });
await assignCrew({ actorUserId: userId, orgId: ops.orgId, jobId: opsJobIds[1]!, memberIds: [memberSam] });
await assignCrew({ actorUserId: userId, orgId: ops.orgId, jobId: opsJobIds[2]!, memberIds: [memberSam] });
// The synthetic jobs have no estimate-send approval in this seed, so their status is set directly on the stored record. Seed-only, never a product path.
await withTenant(ops.orgId, async (tx) => {
  for (const [idx, status] of [[0, "booked"], [1, "booked"], [2, "in_progress"]] as const) {
    const ref = `job:${opsJobIds[idx]}`;
    const [row] = await tx.select({ content: memoryRecords.content }).from(memoryRecords).where(and(eq(memoryRecords.tenantId, ops.orgId), eq(memoryRecords.scopeRef, ref)));
    const rec = JSON.parse(row!.content) as Record<string, unknown>;
    await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, ops.orgId), eq(memoryRecords.scopeRef, ref)));
    await tx.insert(memoryRecords).values({ tenantId: ops.orgId, layer: "org", scopeRef: ref, content: JSON.stringify({ ...rec, status }), trust: "verified", createdByUser: userId });
  }
});
await stopBoss();
await closePool();
console.log(JSON.stringify({ orgId, scoutOrgId: scout.orgId, intelOrgId: intel.orgId, emptyOrgId: empty.orgId, legacyOrgId: legacy.orgId, opsOrgId: ops.orgId, emailTaskId: email.taskId, deleteTaskId: del.taskId, password: PASSWORD }));
