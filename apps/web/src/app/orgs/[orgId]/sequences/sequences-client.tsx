"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { Badge, buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../ui";

interface StepDraft {
  kind: "sms" | "call_task";
  delayHours: string;
  body: string;
}

const emptyStep = (): StepDraft => ({ kind: "sms", delayHours: "0", body: "" });

/** New-sequence form: a name and up to five steps. {name} and {business} fill in per contact. */
export function NewSequence({ orgId }: { orgId: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<StepDraft[]>([emptyStep()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setStep = (i: number, patch: Partial<StepDraft>) => setSteps((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await trpc.sequences.createTemplate.mutate({
        orgId,
        name: name.trim(),
        steps: steps
          .filter((s) => s.body.trim())
          .map((s) => ({ kind: s.kind, delayMinutes: Math.round((Number(s.delayHours) || 0) * 60), body: s.body.trim() })),
      });
      setName("");
      setSteps([emptyStep()]);
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted">Sequence name</span>
        <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder="New lead chase" />
      </label>
      {steps.map((s, i) => (
        <div key={i} className="flex flex-col gap-2 rounded-md border border-line p-3">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="font-medium">Step {i + 1}</span>
            <select className={inputCls} style={{ width: "auto" }} value={s.kind} onChange={(e) => setStep(i, { kind: e.target.value as StepDraft["kind"] })} aria-label={`Step ${i + 1} kind`}>
              <option value="sms">Text (needs approval)</option>
              <option value="call_task">Call task</option>
            </select>
            <label className="flex items-center gap-1 text-muted">
              after
              <input className={inputCls} style={{ width: 72 }} value={s.delayHours} onChange={(e) => setStep(i, { delayHours: e.target.value })} inputMode="numeric" aria-label={`Step ${i + 1} delay in hours`} />
              hours
            </label>
          </div>
          <textarea
            className={inputCls}
            value={s.body}
            onChange={(e) => setStep(i, { body: e.target.value })}
            maxLength={280}
            rows={2}
            placeholder={s.kind === "sms" ? "Hi {name}, thanks for reaching out to {business} — when works for a quick look?" : "Ask about their timeline and address."}
            aria-label={`Step ${i + 1} message`}
          />
        </div>
      ))}
      {steps.length < 5 && (
        <button type="button" className={quietButtonCls} onClick={() => setSteps((rows) => [...rows, emptyStep()])}>
          Add step
        </button>
      )}
      <div>
        <button type="submit" disabled={busy} className={buttonCls}>
          Create sequence
        </button>
      </div>
      <ErrorText message={error} />
    </form>
  );
}

/** Pause/resume a template. */
export function SequenceToggle({ orgId, templateId, active }: { orgId: string; templateId: string; active: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex items-center gap-2">
      <button
        type="button"
        disabled={busy}
        className={quietButtonCls}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await trpc.sequences.setTemplateActive.mutate({ orgId, templateId, active: !active });
            router.refresh();
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {active ? "Pause" : "Resume"}
      </button>
      <ErrorText message={error} />
    </span>
  );
}

interface EnrollmentRowProps {
  id: string;
  name: string;
  state: string;
  stepIndex: number;
  nextRunAt?: string | null;
}

/** One enrollment: who, where in the chase, and a cancel for live ones. */
export function EnrollmentRow({ orgId, enrollment, isManager }: { orgId: string; enrollment: EnrollmentRowProps; isManager: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = enrollment.state === "active" || enrollment.state === "awaiting_approval";
  return (
    <li className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
      <span>
        <strong>{enrollment.name}</strong>{" "}
        <Badge tone={live ? "accent" : enrollment.state === "stopped_optout" ? "danger" : "muted"}>{enrollment.state.replaceAll("_", " ")}</Badge>
        <span className="block text-muted">
          step {enrollment.stepIndex + 1}
          {enrollment.nextRunAt && live ? ` · next ${new Date(enrollment.nextRunAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}
        </span>
      </span>
      {isManager && live && (
        <span className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            className={quietButtonCls}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await trpc.sequences.cancelEnrollment.mutate({ orgId, enrollmentId: enrollment.id });
                router.refresh();
              } catch (err) {
                setError(errorMessage(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            Cancel
          </button>
          <ErrorText message={error} />
        </span>
      )}
    </li>
  );
}

/**
 * Manual enrollment (audit P1-4: templates were creatable but nobody could
 * be enrolled — the enroll mutation had zero UI callers). Consent and quiet
 * hours are still enforced at send time; enrolling sends nothing itself.
 */
export function EnrollForm({ orgId, templates }: { orgId: string; templates: { id: string; name: string }[] }) {
  const router = useRouter();
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await trpc.sequences.enroll.mutate({
        orgId,
        templateId,
        contact: { name: name.trim(), phone: phone.trim(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
        source: "manual",
      });
      setDone(`${name.trim()} is enrolled. The first text step will wait in Approvals.`);
      setName("");
      setPhone("");
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted">Sequence</span>
          <select className={inputCls} value={templateId} onChange={(e) => setTemplateId(e.target.value)} required>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted">Name</span>
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required placeholder="Ana Diaz" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted">Mobile number</span>
          <input className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} required placeholder="(312) 555-0100" inputMode="tel" />
        </label>
        <button type="submit" disabled={busy || !templateId} className={buttonCls}>
          Enroll
        </button>
      </div>
      <p className="text-sm text-muted">Only enroll people who agreed to hear from you by text. Consent, suppression, and quiet hours are re-checked before every send.</p>
      {done && <span className="text-sm text-muted">{done}</span>}
      <ErrorText message={error} />
    </form>
  );
}
