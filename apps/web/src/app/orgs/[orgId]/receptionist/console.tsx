"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../ui";

export function ReceptionistConsole({ orgId, canPublish }: { orgId: string; canPublish: boolean }) {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [content, setContent] = useState("");
  const [channel, setChannel] = useState<"sms" | "voice">("sms");
  const [reply, setReply] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await trpc.receptionist.turn.mutate({ orgId, phone, content, channel, externalId: crypto.randomUUID() });
      setReply(result.reply);
      setSummary(result.summary);
      setContent("");
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function publish(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await trpc.receptionist.slots.mutate({ orgId, slots: [{ startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() }] });
      setStart("");
      setEnd("");
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <form onSubmit={send} className="flex flex-col gap-4">
        <p className="text-base text-muted">Sandbox. The reply is saved on the customer record and is not sent.</p>
        <label className="flex flex-col gap-1 text-base">
          Phone
          <input className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" required />
        </label>
        <label className="flex flex-col gap-1 text-base">
          Channel
          <select className={inputCls} value={channel} onChange={(e) => setChannel(e.target.value as "sms" | "voice")}>
            <option value="sms">Text</option>
            <option value="voice">Call transcript</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-base">
          What they said
          <textarea className={inputCls} value={content} onChange={(e) => setContent(e.target.value)} required rows={3} />
        </label>
        <button className={buttonCls} disabled={busy} type="submit">Save this turn</button>
        <ErrorText message={error} />
        {reply && (
          <div className="rounded-2xl border border-line bg-canvas px-4 py-3">
            <p className="text-sm text-muted">Not sent</p>
            <p className="mt-1 text-base">{reply}</p>
            {summary && <p className="mt-3 text-base text-muted">{summary}</p>}
          </div>
        )}
      </form>
      {canPublish && (
        <form onSubmit={publish} className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">Open a slot</h2>
          <label className="flex flex-col gap-1 text-base">
            Starts
            <input className={inputCls} type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />
          </label>
          <label className="flex flex-col gap-1 text-base">
            Ends
            <input className={inputCls} type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required />
          </label>
          <button className={quietButtonCls} disabled={busy} type="submit">Add the slot</button>
        </form>
      )}
    </div>
  );
}
