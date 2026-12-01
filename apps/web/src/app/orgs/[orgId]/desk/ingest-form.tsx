"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls } from "../../../ui";

const CHANNELS = [
  { id: "sms", label: "Text" },
  { id: "email", label: "Email" },
  { id: "web_form", label: "Web form" },
  { id: "call_summary", label: "Call summary" },
] as const;

export function IngestForm({ orgId }: { orgId: string }) {
  const router = useRouter();
  const [channel, setChannel] = useState<(typeof CHANNELS)[number]["id"]>("sms");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await trpc.desk.ingest.mutate({ orgId, channel, name, phone, email, content, externalId: crypto.randomUUID() });
      router.push(`/orgs/${orgId}/desk/${result.threadId}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-base">
        Channel
        <select className={inputCls} value={channel} onChange={(e) => setChannel(e.target.value as (typeof CHANNELS)[number]["id"])}>
          {CHANNELS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-base">Name<input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="flex flex-col gap-1 text-base">Phone<input className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" /></label>
      <label className="flex flex-col gap-1 text-base">Email<input className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} inputMode="email" /></label>
      <label className="flex flex-col gap-1 text-base">Message<textarea className={inputCls} value={content} onChange={(e) => setContent(e.target.value)} required rows={4} /></label>
      <button className={buttonCls} disabled={busy} type="submit">File it</button>
      <ErrorText message={error} />
    </form>
  );
}
