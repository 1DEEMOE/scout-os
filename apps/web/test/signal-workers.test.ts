import { describe, expect, it } from "vitest";
import { flags, startSignalWorkers, workerHealth } from "../src/server/signal-workers";

describe("signal/intelligence worker flags", () => {
  it("default off; only the exact value 'on' enables; a missing restricted URL keeps both off", async () => {
    expect(flags({})).toEqual({ signal: false, intelligence: false, url: false });
    expect(flags({ WOS_SIGNAL_WORKER: "true", WOS_INTELLIGENCE_WORKER: "1" })).toMatchObject({ signal: false, intelligence: false });
    expect(flags({ WOS_SIGNAL_WORKER: "on" })).toMatchObject({ signal: true, intelligence: false });
    const warns: string[] = [];
    const stop = startSignalWorkers({ WOS_SIGNAL_WORKER: "on", WOS_INTELLIGENCE_WORKER: "on", DATABASE_URL: "postgres://app@x/y" }, { info: () => undefined, warn: (_o, m) => warns.push(m) });
    await stop();
    expect(warns.join(" ")).toMatch(/staying off/);                         // no fallback to DATABASE_URL
    expect(workerHealth().identity.enabled).toBe(false);
    expect(workerHealth().evaluation.enabled).toBe(false);
  });
  it("the two loops are independent switches", async () => {
    const stop = startSignalWorkers({ WOS_INTELLIGENCE_WORKER: "on", SIGNAL_WORKER_DATABASE_URL: "postgres://nobody:x@127.0.0.1:1/none" });
    expect(workerHealth().evaluation.enabled).toBe(true);
    expect(workerHealth().identity.enabled).toBe(false);
    await stop();
  });
});
