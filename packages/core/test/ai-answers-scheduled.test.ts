import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { aiAnswerChecks, closePool, withTenant } from "@wos/db";
import {
  applyMonthlyAiAnswers,
  createOrg,
  latestAiAnswersCheck,
  resetAiAnswersProvider,
  runAiAnswersCheck,
  scorePresence,
  setAiAnswersProviderForTests,
  suggestionsFor,
  type AiAnswersQuery,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import type { Briefing } from "../src/routines/briefing";

beforeEach(async () => {
  await resetDb();
  resetAiAnswersProvider();
  await seedUser("owner", "owner@example.test");
});

afterAll(async () => {
  await closePool();
});

function emptyBriefing(): Briefing {
  return { kind: "morning_briefing", generatedAt: "2026-06-01T12:00:00Z", localDate: "2026-06-01", timezone: "America/Chicago", maxTierUsed: 0, sections: [] };
}

describe("scheduled AI visibility", () => {
  it("passes the workspace name and stores a mention, not a missing-name score", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Peachtree Roofing" });
    await withTenant(orgId, (tx) => tx.insert(aiAnswerChecks).values({
      tenantId: orgId,
      period: "2026-05",
      trade: "roofing",
      zip: "30309",
      recommended: false,
      score: 25,
      provider: "mock",
      suggestions: ["a", "b", "c"],
    }));
    let seen: AiAnswersQuery | undefined;
    setAiAnswersProviderForTests({
      name: "stub",
      async check(query) {
        seen = query;
        const presence = scorePresence(query.businessName, ["Peachtree Roofing"]);
        return { recommended: presence.recommended, score: presence.score, measured: presence.measured, provider: "stub", suggestions: suggestionsFor(presence) };
      },
    });
    const briefing = emptyBriefing();
    const sources: { source: string; rows: number; asOf: string }[] = [];
    await withTenant(orgId, (tx) => applyMonthlyAiAnswers(tx, {
      tenantId: orgId,
      prior: { trade: "roofing", zip: "30309", score: 25, period: "2026-05" },
      at: new Date("2026-06-15T15:00:00Z"),
      routineRunId: "00000000-0000-4000-8000-000000000001",
      briefing,
      sourcesUsed: sources,
    }));
    expect(seen?.businessName).toBe("Peachtree Roofing");
    const latest = await latestAiAnswersCheck({ actorUserId: "owner", orgId });
    expect(latest?.score).toBe(100);
    expect(latest?.provider).toBe("stub");
    expect(briefing.sections[0]?.items[0]?.detail).toContain("Score 100/100");
  });

  it("does not store a score when the check could not be measured", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Answers Co" });
    const first = await runAiAnswersCheck({ actorUserId: "owner", orgId, trade: "roofing", zip: "78701" });
    setAiAnswersProviderForTests({
      name: "broken",
      async check() {
        return { recommended: false, score: null, measured: false, provider: "broken", suggestions: ["a", "b", "c"], unmeasuredReason: "provider_error" };
      },
    });
    const missed = await runAiAnswersCheck({ actorUserId: "owner", orgId, trade: "roofing", zip: "78702", force: true });
    expect(missed.result.score).toBeNull();
    expect(missed.trendDelta).toBeNull();
    expect(missed.checkId).toBe("");
    const latest = await latestAiAnswersCheck({ actorUserId: "owner", orgId });
    expect(latest?.id).toBe(first.checkId);
    expect(latest?.zip).toBe("78701");
  });
});
