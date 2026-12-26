import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { stopBoss } from "@wos/core";
import { appRouter, createCaller } from "../src/server/root";
import { makeContext } from "../src/server/trpc";
import { resetDb, seedUser } from "../../../packages/db/test/helpers";

// Discovers every API procedure and calls it as another org's owner and as a
// signed-out visitor. A procedure added later is covered automatically: it
// must either be listed as not org-scoped below, or refuse both callers.

// org.acceptInvitation exists for people who are NOT members yet (the whole point);
// the token + invited-email match is the gate, covered in org-membership tests.
const NOT_ORG_SCOPED = new Set(["org.create", "org.listMine", "org.acceptInvitation", "onboarding.startSelfServe"]);
const NIL = "00000000-0000-4000-8000-000000000000";

let orgA: string;

/** One input that satisfies every procedure's schema (extra keys are stripped). */
const input = () => ({
  orgId: orgA, demonstration: false, services: ["probe service"], text: "every Friday, list open jobs",
  taskId: NIL,
  prospectId: NIL,
  entityId: NIL,
  eventId: NIL,
  windowDays: 90,
  patch: {},
  draftId: NIL,
  providerEntityId: "probe",
  query: "probe search",
  searchId: NIL,
  key: "probe",
  research: true,
  queries: [],
  action: "research",
  strategy: {},
  businessName: "probe",
  scanResultJson: "{}",
  provenanceJson: "{}",
  invitationId: NIL,
  connectionId: NIL,
  userId: "mallory",
  token: "probe-token-value",
  approvalId: NIL,
  deadLetterId: NIL,
  conversationId: NIL,
  memoryId: NIL,
  threadId: NIL,
  title: "probe",
  identityId: NIL,
  decision: "approve",
  mode: "send_with_approval",
  intent: "probe",
  content: "probe",
  email: "victim@example.test",
  address: "1 Probe Street, Austin, TX 78701",
  role: "owner",
  accessToken: "pat-probe-000000000",
  label: "probe",
  secretKey: "sk_test_probe1",
  budgetCents: 1,
  paused: true,
  spec: { kind: "sales", displayName: "x", instructions: "x", tools: [] },
  opportunityId: NIL,
  requestId: NIL,
  acqPlanId: NIL,
  caseId: NIL,
  csv: "name\nprobe",
  reportDay: "2026-11-01",
  usageRights: "probe probe probe",
  attest: true,
  evidence: "probe evidence",
  reason: "opt_out",
  basis: "existing_customer",
  answers: {},
  profile: {},
  icp: {},
  routineId: NIL,
  kind: "morning_briefing",
  name: "probe",
  hour: 7,
  minute: 0,
  daysOfWeek: [1],
  timezone: "America/New_York",
  clientRef: "probe-000000000",
  changeId: NIL,
  calledNumber: "5551234567",
  // onboarding wizard
  industry: "roofing",
  skipped: ["gmail"],
  mapping: { name: "fullName" },
  zip: "75201",
  county: "Dallas",
  state: "TX",
  // gaps-2
  displayName: "probe desk",
  channelId: NIL,
  slots: [{ startsAt: "2026-12-01T15:00:00.000Z", endsAt: "2026-12-01T16:00:00.000Z" }],
  jobId: NIL,
  filename: "probe.jpg",
  contentType: "image/jpeg",
  bytesBase64: "cHJvYmU=",
  captureAt: "2026-11-05T12:00:00.000Z",
  vendorName: "probe vendor",
  amountCents: 1,
  trade: "roofing",
  documentKind: "invoice",
  // gaps-2: managed numbers
  areaCode: "314",
  phone: "+13145550100",
  status: "pending",
  // jobs workspace
  memberIds: ["mallory"],
  scheduledFor: "2026-12-01T15:00:00.000Z",
  customerName: "probe customer",
  customerEmail: "victim@example.test",
  result: "booked",
  to: "done",
  fields: {},
  jobStatus: "inquiry",
  // native CRM
  dealId: NIL,
  contactId: NIL,
  dealStage: "lead",
  expectedClose: "2026-12-01",
  lostReason: "probe",
  ownerUserId: null,
  probabilities: {},
  form: { enabled: true, intro: "probe", successMessage: "probe", askPhone: true, askCompany: true, askMessage: true },
  // plug-and-play (provisioning refuses anyone who isn't a configured platform admin)
  clientEmail: "victim@example.test",
  confirmEmail: "victim@example.test",
  briefingHour: 7,
  samples: false,
  words: "probe trade",
  // feature batch 1 — extra keys are stripped by procedures that don't use them
  flag: "proof_of_work",
  enabled: false,
  autoConfirm: false,
  reviewUrl: "https://reviews.example/place",
  rating: 5,
  reviewId: NIL,
  // feature batch 3 — lead engine
  winnerId: NIL,
  mergedId: NIL,
  rules: [],
  roundRobin: [],
  fallback: "first_manager",
  staleAfterDays: 7,
  // lead engine (any industry)
  packId: "roofing",
  enabledSources: ["storms"],
  seasonality: false,
  sourceId: "storms",
  cells: ["TX|DALLAS"],
  // batch 6 — outcomes ledger + versioned ICP
  outcomeKind: "inquiry",
  definition: { industries: ["roofing"], states: ["TX"], counties: [], minDealCents: 0, note: "probe" },
  rationale: "probe rationale",
  campaignId: NIL,
  signalKinds: ["hail"],
  seasonMultipliers: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  questions: ["Do you own the property?", "Is the timing right?", "Is it in our service area?"],
  stages: ["new", "contacted", "qualified"],
  smsTemplate: "Hi {name}, this is {business} checking in.",
  whyRelevant: "probe pack relevance explanation",
  limitations: "probe pack data limitations note",
  summary: "probe summary",
  // batch 7 — workspace data feeds
  feedId: NIL,
  feedUrl: "https://feeds.example.test/rows.json",
  feedKind: "wind",
  fieldMap: { ref: "id", location: "address", state: "state", eventAt: "issued_at" },
  licenseName: "probe public data",
  // feature batch 4 — sequences / commerce / chat widget / receptionist / benchmarks
  templateId: NIL,
  enrollmentId: NIL,
  estimateId: NIL,
  steps: [{ kind: "sms", delayMinutes: 0, body: "probe step body" }],
  items: [{ label: "probe item", qty: 1, unitCents: 100 }],
  contact: { name: "probe", phone: "+13145550100" },
  greeting: "probe greeting",
  sharePath: "/e",
  active: true,
  taxRateBps: 825,
  note: "probe note",
  source: "manual",
});

beforeAll(async () => {
  await resetDb();
  await seedUser("alice", "alice@example.test");
  await seedUser("mallory", "mallory@example.test");
  orgA = (await createCaller(makeContext("alice")).org.create({ name: "Victim Co" })).orgId;
  await createCaller(makeContext("mallory")).org.create({ name: "Attacker Co" });
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

const procedures = Object.keys(appRouter._def.procedures).sort();

function call(userId: string | null, path: string) {
  const [ns, fn] = path.split(".") as [string, string];
  const caller = createCaller(makeContext(userId)) as unknown as Record<string, Record<string, (i: unknown) => Promise<unknown>>>;
  return caller[ns]![fn]!(input());
}

describe("every API procedure", () => {
  it("is discovered", () => {
    expect(procedures.length).toBeGreaterThan(30);
  });

  it.each(procedures.filter((p) => !NOT_ORG_SCOPED.has(p)))("%s refuses another org's owner", async (path) => {
    await expect(call("mallory", path)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it.each(procedures)("%s refuses a signed-out caller", async (path) => {
    await expect(call(null, path)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});
