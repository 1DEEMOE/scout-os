"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls, quietButtonCls, Card } from "../../../../ui";
import type { EliteCondition, EliteIntakeField } from "@wos/core";

type Answers = Record<string, string | number | boolean>;

/**
 * Client-side copy of the elite engine's condition matcher. Duplicated on
 * purpose: the engine lives in @wos/core with server-only dependencies, and
 * bundling it into a browser bundle is worse than 15 lines of duplicated
 * logic. The server re-validates everything on submit — this is UX only.
 */
function matches(c: EliteCondition | undefined, a: Answers): boolean {
  if (!c) return true;
  const v = a[c.field];
  switch (c.op) {
    case "eq": return v === c.value;
    case "ne": return v !== c.value;
    case "gt": return typeof v === "number" && typeof c.value === "number" && v > c.value;
    case "gte": return typeof v === "number" && typeof c.value === "number" && v >= c.value;
    case "in": return Array.isArray(c.value) && c.value.includes(String(v));
    case "truthy": return Boolean(v);
    default: return true;
  }
}

/**
 * The intake form renders itself from the industry pack: fields, order,
 * conditionals, and the phrasing a good dispatcher would use all come from
 * the pack, so a moving company and an HVAC shop get different forms with no
 * code fork.
 */
type FieldErrors = Record<string, string>;

function Field({ id, label, hint, required, error, children }: { id: string; label: string; hint?: string; required?: boolean; error?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 text-base">
      <label htmlFor={id} className="font-medium">
        {label}
        {required ? <span aria-hidden className="text-danger"> *</span> : <span className="ml-2 text-sm font-normal text-muted">optional</span>}
      </label>
      {hint && <p id={`${id}-hint`} className="text-sm text-muted">{hint}</p>}
      {children}
      {error && (
        <p id={`${id}-err`} className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function NewJobForm({ orgId, intake }: { orgId: string; intake: EliteIntakeField[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [answers, setAnswers] = useState<Answers>({});

  const visible = useMemo(() => intake.filter((f) => matches(f.showIf, answers)), [intake, answers]);
  const requiredFields = visible.filter((f) => f.required);
  const optionalFields = visible.filter((f) => !f.required);

  function set(id: string, v: string | number | boolean | undefined) {
    setAnswers((a) => {
      const next = { ...a };
      if (v === undefined) delete next[id];
      else next[id] = v;
      return next;
    });
    setFieldErrors((e) => {
      if (!e[id]) return e;
      const { [id]: _drop, ...rest } = e;
      return rest;
    });
  }

  function validate(): FieldErrors {
    const e: FieldErrors = {};
    if (!customerName.trim()) e.customerName = "Enter the customer's name.";
    if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) e.customerEmail = "That doesn't look like an email address.";
    for (const f of visible) {
      const v = answers[f.id];
      if (f.required && (v === undefined || v === "")) {
        e[f.id] = f.type === "select" ? "Choose an option." : f.type === "date" ? "Pick a date." : "This is needed to create the job.";
      } else if (f.type === "number" && typeof v === "number") {
        if (f.min !== undefined && v < f.min) e[f.id] = `Enter ${f.min} or more.`;
        else if (f.max !== undefined && v > f.max) e[f.id] = `Enter ${f.max} or less.`;
      }
    }
    return e;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const found = validate();
    setFieldErrors(found);
    const firstKey = Object.keys(found)[0];
    if (firstKey) {
      document.getElementById(`f-${firstKey}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const { jobId } = await trpc.jobs.create.mutate({
        orgId,
        customerName: customerName.trim(),
        customerEmail: customerEmail || undefined,
        customerPhone: customerPhone || undefined,
        answers,
      });
      router.push(`/orgs/${orgId}/jobs/${jobId}`);
    } catch (err) {
      const raw = errorMessage(err);
      const offline = err instanceof TypeError || /failed to fetch|networkerror|load failed|network request failed/i.test(raw);
      setError(
        offline
          ? "We couldn't confirm that the job was saved. Your entries are still here. Check Jobs before trying again so you don't create a duplicate."
          : raw,
      );
      setBusy(false);
    }
  }

  const renderControl = (f: EliteIntakeField) => {
    const id = `f-${f.id}`;
    const err = fieldErrors[f.id];
    const aria = { "aria-invalid": err ? true : undefined, "aria-describedby": [f.ask ? `${id}-hint` : "", err ? `${id}-err` : ""].filter(Boolean).join(" ") || undefined } as const;
    if (f.type === "select") {
      return (
        <select id={id} className={inputCls} value={String(answers[f.id] ?? "")} onChange={(e) => set(f.id, e.target.value || undefined)} {...aria}>
          <option value="">Choose…</option>
          {(f.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      );
    }
    if (f.type === "boolean") {
      return (
        <span className="flex min-h-12 items-center gap-3">
          <input id={id} type="checkbox" className="h-6 w-6 accent-[var(--accent)]" checked={Boolean(answers[f.id])} onChange={(e) => set(f.id, e.target.checked)} {...aria} />
          <label htmlFor={id} className="text-base">Yes</label>
        </span>
      );
    }
    return (
      <input
        id={id}
        className={inputCls}
        type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"}
        inputMode={f.type === "number" ? "numeric" : undefined}
        min={f.min}
        max={f.max}
        maxLength={200}
        value={answers[f.id] === undefined ? "" : String(answers[f.id])}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === "") return set(f.id, undefined);
          set(f.id, f.type === "number" ? Number(raw) : raw);
        }}
        {...aria}
      />
    );
  };

  const fieldBlock = (f: EliteIntakeField) => (
    <Field key={f.id} id={`f-${f.id}`} label={f.label} hint={f.ask} required={f.required} error={fieldErrors[f.id]}>
      {renderControl(f)}
    </Field>
  );

  const problemCount = Object.keys(fieldErrors).length;

  return (
    <form onSubmit={submit} noValidate className="flex max-w-3xl flex-col gap-6">
      {problemCount > 0 && (
        <div role="alert" className="rounded-[var(--radius-card)] border border-danger/40 bg-danger/5 px-5 py-4 text-base text-danger">
          {problemCount === 1 ? "One thing needs fixing before this job can be created." : `${problemCount} things need fixing before this job can be created.`}
        </div>
      )}

      <Card title="Who is it for?">
        <div className="flex flex-col gap-4">
          <Field id="f-customerName" label="Customer name" required error={fieldErrors.customerName}>
            <input
              id="f-customerName"
              className={inputCls}
              maxLength={120}
              value={customerName}
              onChange={(e) => { setCustomerName(e.target.value); setFieldErrors((x) => { const { customerName: _d, ...r } = x; return r; }); }}
              autoComplete="off"
              aria-invalid={fieldErrors.customerName ? true : undefined}
              aria-describedby={fieldErrors.customerName ? "f-customerName-err" : undefined}
            />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id="f-customerEmail" label="Email" hint="Needed later to send an estimate." error={fieldErrors.customerEmail}>
              <input
                id="f-customerEmail"
                className={inputCls}
                type="email"
                maxLength={200}
                value={customerEmail}
                onChange={(e) => { setCustomerEmail(e.target.value); setFieldErrors((x) => { const { customerEmail: _d, ...r } = x; return r; }); }}
                autoComplete="off"
                aria-invalid={fieldErrors.customerEmail ? true : undefined}
                aria-describedby={["f-customerEmail-hint", fieldErrors.customerEmail ? "f-customerEmail-err" : ""].filter(Boolean).join(" ")}
              />
            </Field>
            <Field id="f-customerPhone" label="Phone">
              <input id="f-customerPhone" className={inputCls} type="tel" maxLength={40} value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} autoComplete="off" />
            </Field>
          </div>
        </div>
      </Card>

      <Card title="What needs doing?">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {requiredFields.map((f) => (
            <div key={f.id} className={f.type === "text" ? "sm:col-span-2" : undefined}>{fieldBlock(f)}</div>
          ))}
        </div>
      </Card>

      {optionalFields.length > 0 && (
        <details className="rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4 shadow-[var(--shadow-raised)]" open={optionalFields.some((f) => answers[f.id] !== undefined)}>
          <summary className="cursor-pointer text-base font-medium">More detail <span className="text-sm font-normal text-muted">({optionalFields.length} optional)</span></summary>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {optionalFields.map((f) => (
              <div key={f.id} className={f.type === "text" ? "sm:col-span-2" : undefined}>{fieldBlock(f)}</div>
            ))}
          </div>
        </details>
      )}

      <ErrorText message={error} />
      <p className="text-sm text-muted">Creating a job saves it and opens it for review. Nothing is sent to the customer from this form.</p>
      <div className="sticky bottom-20 flex flex-wrap items-center gap-3 lg:bottom-4">
        <button type="submit" disabled={busy} className={`${buttonCls} w-full sm:w-auto`}>
          {busy ? "Creating…" : "Create job"}
        </button>
        <Link href={`/orgs/${orgId}/jobs`} className={`${quietButtonCls} w-full text-center sm:w-auto`}>
          Cancel
        </Link>
      </div>
    </form>
  );
}
