import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { AppError, createTask, decideApproval, runTask, setAgentsPaused, stopBoss } from "../src/index";
import { approvalsFor, setupHarness, type Harness } from "./engine-helpers";

/**
 * Audit 2026-12-14 (SEC-09): the kill switch stopped new engine steps but
 * approving a card still fulfilled sends immediately. Paused must block
 * approve; reject stays allowed so the queue can be cleared during an
 * incident.
 */
let h: Harness;

beforeEach(async () => {
  h = await setupHarness();
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

async function pendingApproval() {
  const { taskId } = await createTask({ actorUserId: "member", orgId: h.orgId, intent: "email the client", input: { agentKind: "inbox" } });
  h.setPlan([{ name: "mock.send_email", input: { to: "client@example.test", subject: "Hi", body: "Hello" } }]);
  expect(await runTask(h.orgId, taskId)).toBe("WAITING_FOR_APPROVAL");
  const [ap] = await approvalsFor(h.orgId, taskId);
  return { taskId, approvalId: ap!.id };
}

describe("kill switch vs approvals", () => {
  it("blocks approve while paused, allows reject, and approves again after resume", async () => {
    const { approvalId } = await pendingApproval();
    await setAgentsPaused({ actorUserId: "owner", orgId: h.orgId, paused: true });

    await expect(decideApproval({ actorUserId: "admin", orgId: h.orgId, approvalId, decision: "approve" })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "CONFLICT" && /paused/.test(e.message),
    );
    expect(h.ledger.calls).toBe(0);

    // Rejecting while paused is allowed.
    expect(await decideApproval({ actorUserId: "admin", orgId: h.orgId, approvalId, decision: "reject" })).toEqual({ status: "rejected" });

    // A fresh card approves normally once resumed.
    await setAgentsPaused({ actorUserId: "owner", orgId: h.orgId, paused: false });
    const second = await pendingApproval();
    expect(await decideApproval({ actorUserId: "admin", orgId: h.orgId, approvalId: second.approvalId, decision: "approve" })).toEqual({ status: "approved" });
  });
});
