import { describe, expect, it } from "vitest";
import { shadowCompare, shadowEnabled, summarizeShadow } from "../src/intelligence/shadow";
import { allCh, daysAgo, ev, req } from "./support/intel-fixtures";

describe("shadow comparison", () => {
  it("is off unless exactly 'on'", () => { expect(shadowEnabled({})).toBe(false); expect(shadowEnabled({ WOS_INTELLIGENCE_SHADOW: "true" })).toBe(false); expect(shadowEnabled({ WOS_INTELLIGENCE_SHADOW: "on" })).toBe(true); });
  it("never mutates the request and the canonical engine is never more generous than legacy where provenance is missing", () => {
    const unverifiedReplay = req({ events: [ev("e1", "quote_request", { deliveryMode: "reconciliation", timestampProvenance: "server_receipt", occurredAt: daysAgo(40) })] });
    const snap = JSON.stringify(unverifiedReplay);
    const { row } = shadowCompare(unverifiedReplay);
    expect(JSON.stringify(unverifiedReplay)).toBe(snap);
    expect(row.canonical).not.toBe("hot");
  });
  it("summarizes agreement honestly, including disagreements", () => {
    const rows = [shadowCompare(req({ events: [ev("e1", "quote_request")] })).row, shadowCompare(req({ events: [ev("e2", "quote_request")], suppression: { ...allCh("none"), sms: "suppressed" } })).row, shadowCompare(req({ terminal: ["closed"] })).row];
    const s = summarizeShadow(rows);
    expect(s.total).toBe(3);
    expect(s.agreed + s.canonicalStricter + s.canonicalMoreGenerous).toBe(3);
  });
});
