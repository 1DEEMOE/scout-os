/** Offline crew updates. The server drops a key it has already applied. */

export interface QueuedCrewOp {
  idempotencyKey: string;
  jobId: string;
  type: "status" | "check" | "photo" | "signature";
  status?: "scheduled" | "en_route" | "on_site" | "paused" | "done";
  itemId?: string;
  done?: boolean;
  phase?: "before" | "after";
  sha256?: string;
  bytes?: number;
  name?: string;
  strokeHash?: string;
  at: string;
}

export function enqueueOp(queue: QueuedCrewOp[], op: QueuedCrewOp): QueuedCrewOp[] {
  if (queue.some((row) => row.idempotencyKey === op.idempotencyKey)) return queue;
  return [...queue, op];
}

export function ackOps(queue: QueuedCrewOp[], accepted: readonly string[]): QueuedCrewOp[] {
  const done = new Set(accepted);
  return queue.filter((row) => !done.has(row.idempotencyKey));
}

const KEY = "wos-crew-queue";

export function readQueue(storage: Pick<Storage, "getItem">, orgId: string): QueuedCrewOp[] {
  try {
    const raw = storage.getItem(`${KEY}:${orgId}`);
    const parsed = raw ? (JSON.parse(raw) as QueuedCrewOp[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeQueue(storage: Pick<Storage, "setItem">, orgId: string, queue: QueuedCrewOp[]): void {
  storage.setItem(`${KEY}:${orgId}`, JSON.stringify(queue));
}
