import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ackOps, enqueueOp, readQueue, writeQueue, type QueuedCrewOp } from "../src/app/orgs/[orgId]/crew/queue";

const op = (idempotencyKey: string): QueuedCrewOp => ({ idempotencyKey, jobId: "job-1", type: "check", itemId: "confirm", done: true, at: "2026-12-01T12:00:00.000Z" });

describe("crew offline queue", () => {
  it("keeps a key once and drops only the keys the server accepted", () => {
    const once = enqueueOp([], op("check-0001"));
    expect(enqueueOp(once, op("check-0001"))).toHaveLength(1);
    const two = enqueueOp(once, op("photo-0001"));
    expect(ackOps(two, ["check-0001"]).map((row) => row.idempotencyKey)).toEqual(["photo-0001"]);
  });

  it("round-trips through storage and ignores a corrupt cache", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    writeQueue(storage, "org-1", [op("check-0001")]);
    expect(readQueue(storage, "org-1")).toHaveLength(1);
    expect(readQueue(storage, "org-2")).toEqual([]);
    mem.set("wos-crew-queue:org-1", "{");
    expect(readQueue(storage, "org-1")).toEqual([]);
  });

  it("the service worker only caches same-origin crew pages", () => {
    const src = readFileSync(path.resolve(import.meta.dirname, "../public/crew-sw.js"), "utf8");
    expect(src).toMatch(/pathname\.includes\("\/crew"\)/);
    expect(src).toMatch(/url\.origin !== self\.location\.origin/);
    expect(src).not.toMatch(/https?:\/\//);
  });
});
