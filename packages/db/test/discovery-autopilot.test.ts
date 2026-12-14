import type pg from "pg";
import { describe, expect, it } from "vitest";
import { buildDailySummary, addExclusion, createMockProvider, decideDraft, executeDraft, loadSettings, prepareDraft, proposeFollowUps, runResearchAutomation, saveSettings, sqlSafeguards, templateComposer, LIVE_SENDING_AVAILABLE, type DraftKind, type Safeguards } from "../../core/src/discovery";
import { seed } from "./discovery-seed";
import { applyFile, withP3Scratch, type P3Env } from "./p3-scratch";

// [S] Synthetic businesses, synthetic research results and a labelled MOCK provider on a disposable schema. Proves permission gates, send-time re-checks, limits, idempotency and honest logging. Nothing can reach anyone.
const NOW = new Date("2026-12-06T15:00:00Z"); const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const ME = "Dee"; const SENDER = "Ascend Auto Glass";

const setup = async (e: P3Env) => {
  for (const f of ["0056_discovery_persistence.sql", "0057_discovery_budget.sql", "0058_discovery_continuous.sql", "0059_discovery_autopilot.sql"]) expect(await applyFile(e.owner, f)).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const a = await e.login("app", e.tenantA); const ents = await seed(e.owner, a, ["e0001", "e0002", "e0003", "e0004"]);
  const cat = (await a.query("SELECT category FROM discovered_entities WHERE id = $1", [ents[0]])).rows[0].category as string;
  return { a, ents, cat };
};
const research = (e: P3Env, ent: string, o: { email?: string | null; facts?: boolean } = {}) => e.owner.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap, status, result, updated_at) VALUES (current_setting('app.tenant_id')::uuid, $1, 'v1', 0.05, 'done', $2::jsonb, $3)",
  [ent, JSON.stringify({ facts: o.facts === false ? [] : [{ quote: "We run a fleet of 40 vans across Atlanta", url: "https://acmefleet.example/about", usable: true, topic: "about" }], contacts: o.email === null ? [] : [{ type: "email", value: o.email ?? "fleet@acmefleet.example" }] }), NOW.toISOString()]);
const permit = (a: pg.Client, v: string) => a.query("INSERT INTO communication_permissions (tenant_id, channel, value, basis, evidence, recorded_by) VALUES (current_setting('app.tenant_id')::uuid, 'email', $1, 'inbound_inquiry', 'they wrote to us (synthetic)', 'Dee')", [v]);
const suppress = (a: pg.Client, v: string) => a.query("INSERT INTO suppression_list (tenant_id, channel, value, reason, added_by) VALUES (current_setting('app.tenant_id')::uuid, 'email', $1, 'opt_out', 'Dee')", [v]);
const prep = (a: pg.Client, ent: string, kind: DraftKind, sg: Safeguards, extra: object = {}) => prepareDraft(a, { entityId: ent, kind, actor: ME, sender: SENDER, now: NOW, safeguards: sg, ...extra });
const allOn = async (a: pg.Client, _cat: string) => saveSettings(a, { messagePreparation: true, communicationExecution: true, followupAutomation: true, researchAutomation: true, approvedCategories: (await a.query("SELECT DISTINCT category FROM discovered_entities WHERE decision = 'accepted'")).rows.map((r) => String(r.category)) }, ME, NOW);
const events = async (a: pg.Client) => (await a.query("SELECT control, action, outcome, reason FROM autopilot_events ORDER BY at, id")).rows as { control: string; action: string; outcome: string; reason: string }[];

describe("Autopilot is off by default and honest about what it cannot do", () => {
  it("all controls off, nothing approved; live sending does not exist", async () => {
    expect(LIVE_SENDING_AVAILABLE).toBe(false);
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); const s = await loadSettings(a);
      expect(s).toMatchObject({ researchAutomation: false, messagePreparation: false, communicationExecution: false, followupAutomation: false, approvedCategories: [] });
      const r = await prep(a, ents[0]!, "introduction", sqlSafeguards(a)); expect(r).toMatchObject({ state: "blocked" }); expect((r as { reason: string }).reason).toMatch(/switched off/);
      expect((await events(a)).at(-1)).toMatchObject({ outcome: "blocked", control: "message_preparation" });   // even the refusal is on the record
      expect((await runResearchAutomation(a, { actor: ME, now: NOW })).queued).toBe(0);
    }, { applyUp: false });
  }, 120_000);
});

describe("preparing drafts: every gate fails closed, public contact is never consent", () => {
  it("gates in order: category, research evidence, email found, permission, suppression, exclusion", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents, cat } = await setup(e); const sg = sqlSafeguards(a);
      await saveSettings(a, { messagePreparation: true }, ME, NOW);
      expect(await prep(a, ents[0]!, "introduction", sg)).toMatchObject({ state: "blocked", reason: expect.stringMatching(/No customer category is approved/) });
      await saveSettings(a, { approvedCategories: ["some_other_category"] }, ME, NOW);
      expect(await prep(a, ents[0]!, "introduction", sg)).toMatchObject({ reason: expect.stringMatching(/not one of your approved categories/) });
      await saveSettings(a, { approvedCategories: [cat] }, ME, NOW);
      expect(await prep(a, ents[0]!, "introduction", sg)).toMatchObject({ reason: expect.stringMatching(/no finished research/) });
      await research(e, ents[0]!, { email: null });
      expect(await prep(a, ents[0]!, "introduction", sg)).toMatchObject({ reason: expect.stringMatching(/No email address was found/) });
      await e.owner.query("DELETE FROM discovery_research_tasks"); await research(e, ents[0]!);
      expect(await prep(a, ents[0]!, "introduction", sg)).toMatchObject({ reason: expect.stringMatching(/finding it is not permission to contact/) });   // public email, no permission
      await permit(a, "fleet@acmefleet.example"); await suppress(a, "fleet@acmefleet.example");
      expect(await prep(a, ents[0]!, "introduction", sg)).toMatchObject({ reason: expect.stringMatching(/do-not-contact/) });   // suppression beats permission
      await a.query("DELETE FROM suppression_list").catch(() => undefined); await e.owner.query("DELETE FROM suppression_list");
      await addExclusion(a, ents[0]!, "big competitor's customer", ME);
      expect(await prep(a, ents[0]!, "introduction", sg)).toMatchObject({ reason: expect.stringMatching(/excluded list/) });
      const log = await events(a); expect(log.filter((x) => x.outcome === "blocked").length).toBeGreaterThanOrEqual(6); expect(log.every((x) => x.reason.length > 5)).toBe(true);
    }, { applyUp: false });
  }, 180_000);

  it("a permitted, researched, approved-category business gets a draft that quotes its own page, never claims a need, and carries an opt-out; the same basis is idempotent; the draft is immutable", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents, cat } = await setup(e); const sg = sqlSafeguards(a); await allOn(a, cat); await research(e, ents[0]!); await permit(a, "fleet@acmefleet.example");
      const r = await prep(a, ents[0]!, "introduction", sg); expect(r.state).toBe("prepared"); const id = (r as { draftId: string }).draftId;
      const d = (await a.query("SELECT subject, body, evidence, status, composer, recipient FROM discovery_dummy_never".replace("discovery_dummy_never", "autopilot_drafts"))).rows[0];
      expect(d.status).toBe("prepared"); expect(d.composer).toBe("template (no AI)"); expect(d.recipient).toBe("fleet@acmefleet.example");
      expect(d.body).toMatch(/We run a fleet of 40 vans/); expect(d.body).toMatch(/acmefleet\.example\/about/); expect(d.body).toMatch(/reply STOP/); expect(d.body).toMatch(/not assuming this applies/);
      expect(String(d.body)).not.toMatch(/you need|you are looking for|your business needs|urgent/i); expect(d.evidence).toHaveLength(1);
      expect((await prep(a, ents[0]!, "introduction", sg))).toEqual({ state: "duplicate", draftId: id });
      const sum = await buildDailySummary(a, NOW); expect(sum.waitingForApproval.count).toBe(1); expect(sum.waitingForApproval.text).toMatch(/1 draft is waiting for your review/);   // the summary reflects the real queue
      await expect(a.query("UPDATE autopilot_drafts SET body = 'edited after approval'")).rejects.toThrow(/permission denied/);   // the app role has no grant on content columns
      await expect(e.owner.query("UPDATE autopilot_drafts SET body = 'edited after approval'")).rejects.toThrow(/cannot be edited/);   // and the trigger refuses it even for the owner
      await expect(a.query("DELETE FROM autopilot_drafts")).rejects.toThrow(/permission denied/); await expect(e.owner.query("DELETE FROM autopilot_drafts")).rejects.toThrow(/kept as a record/);
      await expect(a.query("UPDATE autopilot_drafts SET status = 'sent_mock', decided_by = 'x'")).rejects.toThrow(/cannot move/);   // prepared cannot jump to sent
      await expect(a.query("INSERT INTO autopilot_drafts (tenant_id, entity_id, kind, recipient, subject, body, evidence, basis_hash, composer, prepared_by) VALUES (current_setting('app.tenant_id')::uuid, $1, 'introduction', 'x@y.zz', 's', 'b', '[]', repeat('a', 64), 't', 'x')", [ents[1]])).rejects.toThrow();   // first contact needs evidence, at database level
    }, { applyUp: false });
  }, 180_000);

  it("reply-type drafts need a recorded reply; follow-ups need a prior sent introduction; summaries and handoffs are internal", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents, cat } = await setup(e); const sg = sqlSafeguards(a); await allOn(a, cat); await research(e, ents[0]!); await permit(a, "fleet@acmefleet.example");
      expect(await prep(a, ents[0]!, "inbound_response", sg)).toMatchObject({ reason: expect.stringMatching(/recorded reply/) });
      expect(await prep(a, ents[0]!, "follow_up", sg)).toMatchObject({ reason: expect.stringMatching(/earlier introduction/) });
      expect(await prep(a, ents[0]!, "conversation_summary", sg)).toMatchObject({ state: "skipped", reason: expect.stringMatching(/Nothing has been recorded/) });
      await a.query("INSERT INTO discovery_outcome_events (tenant_id, entity_id, kind, actor_id, note) VALUES (current_setting('app.tenant_id')::uuid, $1, 'response_received', 'Dee', 'they replied (synthetic)')", [ents[0]]);
      expect((await prep(a, ents[0]!, "inbound_response", sg)).state).toBe("prepared");
      const sum = await prep(a, ents[0]!, "conversation_summary", sg); expect(sum.state).toBe("prepared");
      const h = await prep(a, ents[0]!, "handoff", sg); expect(h.state).toBe("prepared");
      const docs = (await a.query("SELECT kind, recipient, body FROM autopilot_drafts WHERE kind IN ('conversation_summary', 'handoff')")).rows; expect(docs.every((x) => x.recipient === null)).toBe(true);
      expect(docs.find((x) => x.kind === "conversation_summary").body).toMatch(/does not describe anything that was said/);
    }, { applyUp: false });
  }, 180_000);
});

describe("sending: approval, send-time re-checks, limits, idempotency, mock only", () => {
  it("approve then send hands the exact text to the MOCK provider once; a second call does nothing; the record is labelled mock; nothing is sent when sending is off", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents, cat } = await setup(e); const sg = sqlSafeguards(a); await allOn(a, cat); await research(e, ents[0]!); await permit(a, "fleet@acmefleet.example");
      const id = ((await prep(a, ents[0]!, "introduction", sg)) as { draftId: string }).draftId; const mock = createMockProvider();
      expect(await executeDraft(a, id, { actor: ME, now: NOW, provider: mock, safeguards: sg })).toMatchObject({ state: "blocked" });   // not approved yet
      expect(await decideDraft(a, id, "approve", ME, NOW, sg)).toEqual({ ok: true });
      await saveSettings(a, { communicationExecution: false }, ME, NOW);
      expect(await executeDraft(a, id, { actor: ME, now: NOW, provider: mock, safeguards: sg })).toMatchObject({ state: "blocked", reason: "Sending is switched off." }); expect(mock.sent).toHaveLength(0);
      await saveSettings(a, { communicationExecution: true }, ME, NOW);
      expect(await executeDraft(a, id, { actor: ME, now: NOW, provider: mock, safeguards: sg })).toEqual({ state: "sent_mock" });
      expect(await executeDraft(a, id, { actor: ME, now: NOW, provider: mock, safeguards: sg })).toEqual({ state: "already_sent" });
      expect(mock.sent).toHaveLength(1); expect(mock.sent[0]!.body).toMatch(/We run a fleet/);
      expect((await a.query("SELECT provider FROM autopilot_mock_sends")).rows).toEqual([{ provider: "mock" }]);
      await expect(a.query("INSERT INTO autopilot_mock_sends (tenant_id, draft_id, provider, to_hash) SELECT tenant_id, id, 'sendgrid', repeat('a', 64) FROM autopilot_drafts")).rejects.toThrow();   // a live provider cannot be recorded
      expect((await events(a)).some((x) => x.control === "communication" && x.outcome === "performed" && /TEST provider/.test(x.reason))).toBe(true);
    }, { applyUp: false });
  }, 180_000);

  it("permission revoked or address suppressed AFTER approval: blocked at send time and the provider is never called; approvals expire after 7 days", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents, cat } = await setup(e); const sg = sqlSafeguards(a); await allOn(a, cat); const mock = createMockProvider();
      await research(e, ents[0]!); await permit(a, "fleet@acmefleet.example");
      const d1 = ((await prep(a, ents[0]!, "introduction", sg)) as { draftId: string }).draftId; await decideDraft(a, d1, "approve", ME, NOW, sg);
      await suppress(a, "fleet@acmefleet.example");
      expect(await executeDraft(a, d1, { actor: ME, now: NOW, provider: mock, safeguards: sg })).toMatchObject({ state: "blocked", reason: expect.stringMatching(/do-not-contact/) });
      expect(mock.sent).toHaveLength(0); expect((await a.query("SELECT status FROM autopilot_drafts WHERE id = $1", [d1])).rows[0].status).toBe("blocked");
      // approval blocked outright when permission is gone
      await research(e, ents[1]!, { email: "ops@other.example" }).catch(() => undefined);
      await e.owner.query("UPDATE discovery_research_tasks SET result = jsonb_set(result, '{contacts}', '[{\"type\":\"email\",\"value\":\"ops@other.example\"}]') WHERE entity_id = $1", [ents[1]]);
      await permit(a, "ops@other.example"); const d2 = ((await prep(a, ents[1]!, "introduction", sg)) as { draftId: string }).draftId;
      await a.query("UPDATE communication_permissions SET revoked_at = now(), revoked_by = 'Dee' WHERE value = 'ops@other.example'");
      expect(await decideDraft(a, d2, "approve", ME, NOW, sg)).toMatchObject({ ok: false, reason: expect.stringMatching(/no longer recorded/) });
      // expiry
      await research(e, ents[2]!); await e.owner.query("UPDATE discovery_research_tasks SET result = jsonb_set(result, '{contacts}', '[{\"type\":\"email\",\"value\":\"c@third.example\"}]') WHERE entity_id = $1", [ents[2]]); await permit(a, "c@third.example");
      const d3 = ((await prep(a, ents[2]!, "introduction", sg)) as { draftId: string }).draftId; await decideDraft(a, d3, "approve", ME, NOW, sg);
      expect(await executeDraft(a, d3, { actor: ME, now: day(8), provider: mock, safeguards: sg })).toMatchObject({ state: "expired" }); expect(mock.sent).toHaveLength(0);
    }, { applyUp: false });
  }, 240_000);

  it("the platform's own suppression gate is authoritative: when it throws, the address is treated as suppressed (fail closed)", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents, cat } = await setup(e); await allOn(a, cat); await research(e, ents[0]!); await permit(a, "fleet@acmefleet.example");
      const failing = sqlSafeguards(a, async () => { throw new Error("ledger unreadable"); });
      expect(await prep(a, ents[0]!, "introduction", failing)).toMatchObject({ state: "blocked", reason: expect.stringMatching(/do-not-contact/) });
    }, { applyUp: false });
  }, 120_000);

  it("daily limits are atomic: four concurrent preparations with a limit of 3 produce exactly 3 drafts; the send limit holds back the rest as approved", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents, cat } = await setup(e); const sg = sqlSafeguards(a); await allOn(a, cat); await saveSettings(a, { dailyDraftLimit: 3 }, ME, NOW);
      for (let i = 0; i < 4; i++) { await research(e, ents[i]!); await e.owner.query("UPDATE discovery_research_tasks SET result = jsonb_set(result, '{contacts}', $2::jsonb) WHERE entity_id = $1", [ents[i], JSON.stringify([{ type: "email", value: `b${i}@x.example` }])]); await permit(a, `b${i}@x.example`); }
      const clients = await Promise.all(Array.from({ length: 4 }, () => e.login("app", e.tenantA)));
      const out = await Promise.all(clients.map((c, i) => prep(c, ents[i]!, "introduction", sqlSafeguards(c), {})));
      expect(out.filter((o) => o.state === "prepared")).toHaveLength(3); expect(out.filter((o) => o.state === "skipped")).toHaveLength(1);
      expect((await a.query("SELECT count(*)::int n FROM autopilot_drafts")).rows[0].n).toBe(3);
      expect((await a.query("SELECT n FROM autopilot_usage WHERE what = 'draft'")).rows[0].n).toBe(3);
      // send limit
      await saveSettings(a, { dailySendLimit: 1 }, ME, NOW); const mock = createMockProvider(); const ids = (await a.query("SELECT id FROM autopilot_drafts")).rows.map((r) => String(r.id));
      for (const id of ids) await decideDraft(a, id, "approve", ME, NOW, sg);
      const res = []; for (const id of ids) res.push((await executeDraft(a, id, { actor: ME, now: NOW, provider: mock, safeguards: sg })).state);
      expect(res.filter((s) => s === "sent_mock")).toHaveLength(1); expect(res.filter((s) => s === "skipped")).toHaveLength(2); expect(mock.sent).toHaveLength(1);
      expect((await a.query("SELECT count(*)::int n FROM autopilot_drafts WHERE status = 'approved'")).rows[0].n).toBe(2);   // held back, still approved
    }, { applyUp: false });
  }, 240_000);
});

describe("send-time re-checks that can only be proved by changing things AFTER approval", () => {
  const approved = async (e: P3Env) => {
    const { a, ents, cat } = await setup(e); const sg = sqlSafeguards(a); await allOn(a, cat); await research(e, ents[0]!); await permit(a, "fleet@acmefleet.example");
    const id = ((await prep(a, ents[0]!, "introduction", sg)) as { draftId: string }).draftId; await decideDraft(a, id, "approve", ME, NOW, sg);
    return { a, ents, sg, id, mock: createMockProvider() };
  };
  it("permission revoked after approval blocks the send", async () => {
    await withP3Scratch(async (e) => {
      const { a, sg, id, mock } = await approved(e);
      await a.query("UPDATE communication_permissions SET revoked_at = now(), revoked_by = 'Dee' WHERE value = 'fleet@acmefleet.example'");
      expect(await executeDraft(a, id, { actor: ME, now: NOW, provider: mock, safeguards: sg })).toMatchObject({ state: "blocked", reason: expect.stringMatching(/no longer recorded/) }); expect(mock.sent).toHaveLength(0);
    }, { applyUp: false });
  }, 120_000);
  it("a business excluded after approval blocks the send", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents, sg, id, mock } = await approved(e);
      await addExclusion(a, ents[0]!, "changed our mind", ME);
      expect(await executeDraft(a, id, { actor: ME, now: NOW, provider: mock, safeguards: sg })).toMatchObject({ state: "blocked", reason: expect.stringMatching(/excluded list/) }); expect(mock.sent).toHaveLength(0);
    }, { applyUp: false });
  }, 120_000);
  it("two workers sending the same approved draft at the same moment reach the provider once", async () => {
    await withP3Scratch(async (e) => {
      const { a, id, mock } = await approved(e); void a;
      const [c1, c2, c3] = await Promise.all([e.login("app", e.tenantA), e.login("app", e.tenantA), e.login("app", e.tenantA)]);
      const out = await Promise.all([c1!, c2!, c3!].map((c) => executeDraft(c, id, { actor: ME, now: NOW, provider: mock, safeguards: sqlSafeguards(c) })));
      expect(mock.sent).toHaveLength(1); expect(out.filter((o) => o.state === "sent_mock")).toHaveLength(1); expect(out.filter((o) => o.state === "already_sent")).toHaveLength(2);
      expect(Number((await a.query("SELECT count(*) n FROM autopilot_mock_sends")).rows[0].n)).toBe(1);
      expect(Number((await a.query("SELECT n FROM autopilot_usage WHERE what = 'send'")).rows[0].n)).toBe(1);   // the losers gave their slot back
    }, { applyUp: false });
  }, 180_000);
  it("a composer that returns no evidence cannot produce a first-contact draft, even when research exists", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents, cat } = await setup(e); const sg = sqlSafeguards(a); await allOn(a, cat); await research(e, ents[0]!); await permit(a, "fleet@acmefleet.example");
      const empty = () => ({ subject: "Hello", body: "Hello there. reply STOP to opt out.", evidence: [], composer: "test", costUsd: 0 });
      expect(await prep(a, ents[0]!, "introduction", sg, { composer: empty })).toMatchObject({ state: "blocked", reason: expect.stringMatching(/no evidence behind it/) });
      expect(Number((await a.query("SELECT count(*) n FROM autopilot_drafts")).rows[0].n)).toBe(0);
    }, { applyUp: false });
  }, 120_000);
});

describe("follow-ups and research automation", () => {
  it("follow-up drafts appear only after the wait, once per business, never after a reply, and only as drafts; off means off", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents, cat } = await setup(e); const sg = sqlSafeguards(a); await allOn(a, cat); await research(e, ents[0]!); await permit(a, "fleet@acmefleet.example"); const mock = createMockProvider();
      const intro = ((await prep(a, ents[0]!, "introduction", sg)) as { draftId: string }).draftId; await decideDraft(a, intro, "approve", ME, NOW, sg); await executeDraft(a, intro, { actor: ME, now: NOW, provider: mock, safeguards: sg });
      expect(await proposeFollowUps(a, { actor: ME, sender: SENDER, now: day(3), safeguards: sg })).toMatchObject({ considered: 0 });   // too soon
      const later = { actor: ME, sender: SENDER, now: day(8), safeguards: sg };
      expect(await proposeFollowUps(a, later)).toEqual({ considered: 1, prepared: 1, refused: 0 });
      expect((await a.query("SELECT kind, status FROM autopilot_drafts WHERE kind = 'follow_up'")).rows).toEqual([{ kind: "follow_up", status: "prepared" }]);   // a draft, not a send
      expect(mock.sent).toHaveLength(1);
      expect(await proposeFollowUps(a, later)).toMatchObject({ prepared: 0 });   // only one per business
      await saveSettings(a, { followupAutomation: false }, ME, NOW); expect(await proposeFollowUps(a, later)).toEqual({ considered: 0, prepared: 0, refused: 0 });
    }, { applyUp: false });
  }, 180_000);

  it("research automation queues only approved-category, non-excluded, unresearched businesses through the budget queue and stops at its daily limit", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents, cat } = await setup(e); await allOn(a, cat); await saveSettings(a, { dailyResearchLimit: 2 }, ME, NOW);
      await addExclusion(a, ents[0]!, undefined, ME);
      const r = await runResearchAutomation(a, { actor: ME, now: NOW });
      const inCat = (await a.query("SELECT count(*)::int n FROM discovered_entities WHERE decision = 'accepted'")).rows[0].n as number;
      expect(r.queued).toBe(Math.min(2, inCat - 1)); const queuedIds = (await a.query("SELECT entity_id FROM discovery_research_tasks")).rows.map((x) => x.entity_id); expect(queuedIds).not.toContain(ents[0]);
      expect((await a.query("SELECT count(*)::int n FROM discovery_budget_reservations")).rows[0].n).toBe(r.queued);   // every queued task reserved budget
    }, { applyUp: false });
  }, 180_000);
});

describe("roles, tenants, rollback", () => {
  it("append-only log, column limits, tenant isolation, templates never claim need; 0059 rolls down and up", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e);
      await saveSettings(a, { messagePreparation: true }, ME, NOW);
      await expect(a.query("UPDATE autopilot_events SET reason = 'x'")).rejects.toThrow(); await expect(a.query("DELETE FROM autopilot_events")).rejects.toThrow();
      await expect(a.query("UPDATE autopilot_settings SET tenant_id = tenant_id")).rejects.toThrow();
      const b = await e.login("app", e.tenantB); expect((await b.query("SELECT count(*)::int n FROM autopilot_events")).rows[0].n).toBe(0); expect((await loadSettings(b)).messagePreparation).toBe(false);
      await expect(b.query("INSERT INTO autopilot_exclusions (tenant_id, provider_entity_id, name, created_by) VALUES ($1, 'x', 'x', 'x')", [e.tenantA])).rejects.toThrow();
      for (const k of ["introduction", "partnership_inquiry", "follow_up", "inbound_response", "appointment_request", "quote_request"] as DraftKind[]) {
        const t = templateComposer({ kind: k, sender: SENDER, ctx: { id: "x", name: "Acme", category: "x", providerId: "p", facts: [{ quote: "We run vans", url: "https://acme.example" }], emails: [], demand: [], events: [], sentKinds: [], excluded: false, dismissed: false } });
        expect(t.body).toMatch(/reply STOP/); expect(t.body).not.toMatch(/you need|you are looking for|your business needs|urgent|limited time/i);
      }
      void ents; expect(await applyFile(e.owner, "0059_discovery_autopilot.down.sql")).toBeUndefined(); expect(await applyFile(e.owner, "0059_discovery_autopilot.sql")).toBeUndefined();
    }, { applyUp: false });
  }, 180_000);
});
