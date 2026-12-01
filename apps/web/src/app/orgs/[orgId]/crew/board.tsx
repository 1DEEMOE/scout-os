"use client";
import { useEffect, useState } from "react";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../ui";
import { ackOps, enqueueOp, readQueue, writeQueue, type QueuedCrewOp } from "./queue";

interface Check { id: string; label: string; done: boolean }
interface Photo { id: string; phase: "before" | "after"; sha256: string }
interface Job {
  id: string;
  customerName: string;
  title: string;
  address: string;
  scheduledFor: string;
  status: string;
  navUrl: string;
  checklist: Check[];
  photos: Photo[];
  signature: { name: string } | null;
}

async function sha256(bytes: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function CrewBoard({ orgId, initial }: { orgId: string; initial: Job[] }) {
  const [jobs, setJobs] = useState(initial);
  const [online, setOnline] = useState(true);
  const [queued, setQueued] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    try {
      localStorage.setItem(`wos-crew-cache:${orgId}`, JSON.stringify(initial));
    } catch {
      // The list still renders from the server payload.
    }
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/crew-sw.js").catch(() => undefined);
    }
    setQueued(readQueue(localStorage, orgId).length);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, [orgId, initial]);

  useEffect(() => {
    if (!online) {
      try {
        const cached = localStorage.getItem(`wos-crew-cache:${orgId}`);
        if (cached) setJobs(JSON.parse(cached) as Job[]);
      } catch {
        // Keep the jobs already on screen.
      }
      return;
    }
    const pending = readQueue(localStorage, orgId);
    if (!pending.length) return;
    trpc.crew.sync.mutate({ orgId, ops: pending }).then((result) => {
      const left = ackOps(pending, result.accepted);
      writeQueue(localStorage, orgId, left);
      setQueued(left.length);
    }).catch((err) => setError(errorMessage(err)));
  }, [online, orgId]);

  function queue(op: QueuedCrewOp) {
    const next = enqueueOp(readQueue(localStorage, orgId), op);
    writeQueue(localStorage, orgId, next);
    setQueued(next.length);
    if (online) {
      trpc.crew.sync.mutate({ orgId, ops: next }).then((result) => {
        const left = ackOps(next, result.accepted);
        writeQueue(localStorage, orgId, left);
        setQueued(left.length);
      }).catch((err) => setError(errorMessage(err)));
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <p className="text-base" role="status">{online ? "Online. Updates sync now." : "Offline. Updates stay on this phone and sync later."}{queued > 0 ? ` ${queued} waiting.` : ""}</p>
      <ErrorText message={error} />
      {jobs.map((job) => (
        <article key={job.id} className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-4">
          <header>
            <h2 className="text-xl font-semibold">{job.customerName}</h2>
            <p className="text-base text-muted">{job.title} · {job.status}</p>
            <a className="mt-2 inline-flex min-h-11 items-center text-base underline" href={job.navUrl}>Open navigation</a>
          </header>
          <ul className="flex flex-col gap-2">
            {job.checklist.map((item) => (
              <li key={item.id}>
                <label className="flex min-h-11 items-center gap-3 text-base">
                  <input type="checkbox" checked={item.done} onChange={(e) => {
                    item.done = e.target.checked;
                    setJobs([...jobs]);
                    queue({ idempotencyKey: `check-${job.id.slice(0, 8)}-${item.id}-${e.target.checked ? "1" : "0"}`, jobId: job.id, type: "check", itemId: item.id, done: e.target.checked, at: new Date().toISOString() });
                  }} />
                  {item.label}
                </label>
              </li>
            ))}
          </ul>
          <div className="grid grid-cols-2 gap-3">
            {(["before", "after"] as const).map((phase) => (
              <label key={phase} className={`${quietButtonCls} cursor-pointer`}>
                {job.photos.some((photo) => photo.phase === phase) ? `${phase} saved` : `${phase} photo`}
                <input className="sr-only" type="file" accept="image/*" capture="environment" onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const hash = await sha256(await file.arrayBuffer());
                  job.photos.push({ id: hash, phase, sha256: hash });
                  setJobs([...jobs]);
                  queue({ idempotencyKey: `photo-${phase}-${hash.slice(0, 12)}`, jobId: job.id, type: "photo", phase, sha256: hash, bytes: file.size, at: new Date().toISOString() });
                }} />
              </label>
            ))}
          </div>
          <p className="text-sm text-muted">The photo stays on this phone. The shop keeps the hash and whether it was before or after.</p>
          <form className="flex flex-col gap-3" onSubmit={async (e) => {
            e.preventDefault();
            const name = (names[job.id] ?? "").trim();
            const hash = await sha256(new TextEncoder().encode(`${name}|${job.id}`));
            job.signature = { name };
            setJobs([...jobs]);
            queue({ idempotencyKey: `sign-${job.id.slice(0, 8)}-${hash.slice(0, 8)}`, jobId: job.id, type: "signature", name, strokeHash: hash, at: new Date().toISOString() });
          }}>
            <label className="flex flex-col gap-1 text-base">
              Customer signature (typed name)
              <input className={inputCls} value={names[job.id] ?? ""} onChange={(e) => setNames({ ...names, [job.id]: e.target.value })} required={false} />
            </label>
            <button className={quietButtonCls} type="submit" disabled={Boolean(job.signature)}> {job.signature ? `Signed by ${job.signature.name}` : "Save signature"}</button>
          </form>
          <div className="flex flex-wrap gap-2">
            {(["en_route", "on_site", "paused", "done"] as const).map((status) => (
              <button key={status} className={status === "done" ? buttonCls : quietButtonCls} type="button" onClick={() => {
                job.status = status;
                setJobs([...jobs]);
                queue({ idempotencyKey: `status-${job.id.slice(0, 8)}-${status}`, jobId: job.id, type: "status", status, at: new Date().toISOString() });
              }}>{status.replace("_", " ")}</button>
            ))}
          </div>
        </article>
      ))}
    </div>
  );
}
