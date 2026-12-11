import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchNwsAlerts, resetNwsCache } from "../src/speed/nws";

describe("NWS fetch on private staging", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetNwsCache(); });
  it("never touches the network when WOS_DEPLOY_ENV=staging", async () => {
    vi.stubEnv("WOS_DEPLOY_ENV", "staging");
    const spy = vi.fn(async () => { throw new Error("network used"); });
    vi.stubGlobal("fetch", spy);
    const r = await fetchNwsAlerts({ direct: true, area: "GA" });
    expect(spy).not.toHaveBeenCalled();
    expect(r.alerts).toEqual([]);
  });
});
