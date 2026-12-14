import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ingestRuntime, resetIngestRuntimeForTests } from "../src/server/signal-ingest";

const ring = () => JSON.stringify({ active: 1, keys: { "1": randomBytes(32).toString("base64") } });
const good = () => ({ WOS_SIGNAL_INGEST: "on", SIGNAL_INGEST_DATABASE_URL: "postgres://t0049_p3_ingest:x@127.0.0.1:1/none", WOS_SIGNAL_KEYRING_CONTACT: ring(), WOS_SIGNAL_KEYRING_REPLAY: ring(), WOS_SIGNAL_KEYRING_ENDPOINT: ring() });
afterEach(() => resetIngestRuntimeForTests());

describe("signal ingest runtime configuration (fail closed, never a fallback to the application login)", () => {
  it("is OFF unless explicitly enabled", () => {
    expect(ingestRuntime({}).mode).toBe("off");
    expect(ingestRuntime({ ...good(), WOS_SIGNAL_INGEST: "true" }).mode).toBe("off");
    expect(ingestRuntime({ ...good(), WOS_SIGNAL_INGEST: undefined }).mode).toBe("off");
  });
  it("enabled with everything present: on", () => {
    expect(ingestRuntime(good()).mode).toBe("on");
  });
  it("enabled but missing the restricted connection: misconfigured, even when DATABASE_URL exists", () => {
    expect(ingestRuntime({ ...good(), SIGNAL_INGEST_DATABASE_URL: undefined, DATABASE_URL: "postgres://app_user:x@127.0.0.1:1/none" }).mode).toBe("misconfigured");
  });
  it("enabled but any keyring missing, malformed or reused: misconfigured", () => {
    for (const k of ["WOS_SIGNAL_KEYRING_CONTACT", "WOS_SIGNAL_KEYRING_REPLAY", "WOS_SIGNAL_KEYRING_ENDPOINT"]) {
      expect(ingestRuntime({ ...good(), [k]: undefined }).mode, k).toBe("misconfigured");
      expect(ingestRuntime({ ...good(), [k]: "{}" }).mode, k).toBe("misconfigured");
    }
    const shared = ring();
    expect(ingestRuntime({ ...good(), WOS_SIGNAL_KEYRING_CONTACT: shared, WOS_SIGNAL_KEYRING_REPLAY: shared }).mode).toBe("misconfigured");
  });
});
