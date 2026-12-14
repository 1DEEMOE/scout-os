import { afterAll, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { GET } from "../src/app/api/healthz/route";

afterAll(async () => {
  await closePool();
});

describe("/api/healthz", () => {
  it("returns only ok to an anonymous caller", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("returns queue detail only with the health token", async () => {
    process.env.WOS_HEALTHZ_TOKEN = "health-token-test";
    const denied = await GET(new Request("http://localhost/api/healthz", { headers: { "x-wos-health-token": "nope" } }));
    expect(await denied.json()).toEqual({ ok: true });
    const allowed = await GET(new Request("http://localhost/api/healthz", { headers: { "x-wos-health-token": "health-token-test" } }));
    const body = await allowed.json();
    expect(body.ok).toBe(true);
    expect(body).toHaveProperty("queueBacklog");
    expect(body).toHaveProperty("degraded");
    expect(body.intelligence).toEqual({ ready: expect.any(Boolean), failing: expect.any(Array) });   // F02: restricted detail exists only behind the token
    delete process.env.WOS_HEALTHZ_TOKEN;
  });
});
