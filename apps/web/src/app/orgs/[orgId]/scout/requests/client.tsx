"use client";
import { useState } from "react";
import type { QuoteRequest } from "@wos/core";
import { errorMessage, trpc } from "@/lib/trpc";
import { Badge, buttonCls, Card, ErrorText, inputCls, quietButtonCls } from "../../../../ui";

const SERVICES: [string, string][] = [["chip_repair", "Chip or crack repair"], ["windshield", "Windshield replacement"], ["side_rear", "Side or rear glass"]];
const WINDOWS: [string, string][] = [["morning", "Morning"], ["afternoon", "Afternoon"], ["any", "Any time"]];
const CONTACT: [string, string][] = [["email", "Email"], ["text", "Text message"], ["call", "Phone call"]];
const label = "mb-1 block text-sm font-medium";

export function RequestsClient({ orgId, canEdit, initial, realCollection }: { orgId: string; canEdit: boolean; initial: QuoteRequest[]; realCollection: string }) {
  const [list, setList] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState({ name: "", email: "", phone: "", service: "windshield", year: "", make: "", model: "", adas: "yes", zip: "", mobile: "yes", date: "", window: "morning", contact: "email" });
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));
  const reload = async () => setList(await trpc.scout.quoteRequestList.query({ orgId }));
  const run = async (key: string, fn: () => Promise<void>) => { setBusy(key); setErr(null); try { await fn(); await reload(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(null); } };
  const add = () => run("add", async () => {
    await trpc.scout.quoteRequestRecord.mutate({
      orgId, customerName: f.name, customerEmail: f.email, customerPhone: f.phone || undefined,
      answers: { glass_service: f.service, vehicle_year: Number(f.year), vehicle_make: f.make, vehicle_model: f.model, ...(f.service === "windshield" ? { adas_camera: f.adas } : {}), insurance_claim: false, service_zip: f.zip, mobile_service: f.mobile === "yes", preferred_date: f.date, preferred_window: f.window, contact_preference: f.contact },
    });
    setF((p) => ({ ...p, name: "", email: "", phone: "", year: "", make: "", model: "" }));
  });
  const start = (id: string) => run(`start-${id}`, async () => { const r = await trpc.scout.quoteRequestStart.mutate({ orgId, requestId: id }); window.location.href = `/orgs/${orgId}/jobs/${r.jobId}`; });
  return (
    <div className="space-y-6">
      <Card>
        <div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold">Real customer requests</h2><Badge tone="muted">{realCollection === "disabled" ? "Switched off" : realCollection}</Badge></div>
        <p className="mt-1 text-base text-muted">Nothing here comes from the public. Every request below was typed in by your team as a rehearsal, and it is labelled practice everywhere it appears. Nobody is contacted.</p>
      </Card>
      {canEdit ? (
        <Card>
          <h2 className="text-lg font-semibold">Add a practice request</h2>
          <form className="mt-3 grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <div><label className={label} htmlFor="q-name">Customer name</label><input id="q-name" className={inputCls} value={f.name} onChange={(e) => set("name", e.target.value)} required /></div>
            <div><label className={label} htmlFor="q-email">Customer email</label><input id="q-email" type="email" className={inputCls} value={f.email} onChange={(e) => set("email", e.target.value)} required /></div>
            <div><label className={label} htmlFor="q-phone">Phone (optional)</label><input id="q-phone" className={inputCls} value={f.phone} onChange={(e) => set("phone", e.target.value)} /></div>
            <div><label className={label} htmlFor="q-service">Glass service</label><select id="q-service" className={inputCls} value={f.service} onChange={(e) => set("service", e.target.value)}>{SERVICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
            <div><label className={label} htmlFor="q-year">Vehicle year</label><input id="q-year" inputMode="numeric" className={inputCls} value={f.year} onChange={(e) => set("year", e.target.value)} required /></div>
            <div><label className={label} htmlFor="q-make">Vehicle make</label><input id="q-make" className={inputCls} value={f.make} onChange={(e) => set("make", e.target.value)} required /></div>
            <div><label className={label} htmlFor="q-model">Vehicle model</label><input id="q-model" className={inputCls} value={f.model} onChange={(e) => set("model", e.target.value)} required /></div>
            {f.service === "windshield" ? <div><label className={label} htmlFor="q-adas">Camera or sensors behind the glass</label><select id="q-adas" className={inputCls} value={f.adas} onChange={(e) => set("adas", e.target.value)}><option value="yes">Yes</option><option value="no">No</option><option value="unsure">Not sure</option></select></div> : null}
            <div><label className={label} htmlFor="q-zip">Service ZIP code</label><input id="q-zip" inputMode="numeric" className={inputCls} value={f.zip} onChange={(e) => set("zip", e.target.value)} required /></div>
            <div><label className={label} htmlFor="q-mobile">Service</label><select id="q-mobile" className={inputCls} value={f.mobile} onChange={(e) => set("mobile", e.target.value)}><option value="yes">Come to the customer</option><option value="no">Customer brings the vehicle</option></select></div>
            <div><label className={label} htmlFor="q-date">Preferred date</label><input id="q-date" type="date" className={inputCls} value={f.date} onChange={(e) => set("date", e.target.value)} required /></div>
            <div><label className={label} htmlFor="q-window">Preferred time</label><select id="q-window" className={inputCls} value={f.window} onChange={(e) => set("window", e.target.value)}>{WINDOWS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
            <div><label className={label} htmlFor="q-contact">How to reach them</label><select id="q-contact" className={inputCls} value={f.contact} onChange={(e) => set("contact", e.target.value)}>{CONTACT.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
            <div className="sm:col-span-2"><button type="submit" className={buttonCls} disabled={busy !== null}>{busy === "add" ? "Adding…" : "Add practice request"}</button></div>
          </form>
        </Card>
      ) : <Card><p className="text-base text-muted">Viewers cannot see or add quote requests.</p></Card>}
      <ErrorText message={err} />
      <section aria-labelledby="req-list">
        <h2 id="req-list" className="mb-2 text-lg font-semibold">Requests ({list.length})</h2>
        {list.length === 0 ? <p className="text-base text-muted">No practice requests yet.</p> : (
          <ul className="space-y-3">
            {list.map((q) => (
              <li key={q.id}>
                <Card>
                  <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{q.customerName}</span><Badge tone="warn">Practice (synthetic)</Badge><Badge tone={q.verification.status === "verified" ? "accent" : "muted"}>{q.verification.status === "verified" ? "Confirmed with customer" : "Not yet confirmed"}</Badge>{q.jobId ? <Badge tone="accent">Quote started</Badge> : null}</div>
                  <p className="mt-1 text-base text-muted">{String(q.answers.vehicle_year)} {String(q.answers.vehicle_make)} {String(q.answers.vehicle_model)} · ZIP {q.zip} · {String(q.answers.preferred_date)}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {q.verification.status !== "verified" ? <button className={quietButtonCls} disabled={busy !== null} onClick={() => void run(`v-${q.id}`, async () => { await trpc.scout.quoteRequestVerify.mutate({ orgId, requestId: q.id, note: "Confirmed by callback" }); })}>I confirmed this with the customer</button> : null}
                    {q.verification.status === "verified" && !q.jobId ? <button className={buttonCls} disabled={busy !== null} onClick={() => void start(q.id)}>Start the quote</button> : null}
                    {q.jobId ? <a className={quietButtonCls} href={`/orgs/${orgId}/jobs/${q.jobId}`}>Open the job</a> : null}
                    {q.verification.status === "verified" ? <a className={quietButtonCls} href={`/orgs/${orgId}/scout/find`}>See it in Find customers</a> : null}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
