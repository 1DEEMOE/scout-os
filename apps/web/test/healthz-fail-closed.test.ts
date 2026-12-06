import { afterAll, describe, expect, it, vi } from "vitest";
import { closePool } from "@wos/db";

// F02 (independent review): a schema inspection that ERRORS must never read as healthy.
vi.mock("../src/server/schema-readiness", () => ({ missingSchema: async () => { throw new Error("information_schema unreadable"); } }));
import { GET } from "../src/app/api/healthz/route";

afterAll(async () => { await closePool(); });

describe("/api/healthz fails closed", () => {
  it("answers 503 { ok: false } when schema inspection throws, and leaks nothing about why", async () => {
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false });
    process.env.WOS_HEALTHZ_TOKEN = "t-token";
    const authed = await GET(new Request("http://localhost/api/healthz", { headers: { "x-wos-health-token": "t-token" } }));
    expect(authed.status).toBe(503);
    expect(await authed.json()).toEqual({ ok: false });
    delete process.env.WOS_HEALTHZ_TOKEN;
  });
});
