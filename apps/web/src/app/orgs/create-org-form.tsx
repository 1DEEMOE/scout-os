"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls } from "../ui";

export function CreateOrgForm({ next, firstRun = false }: { next?: string; firstRun?: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(form: FormData) {
    const name = String(form.get("name") ?? "").trim();
    if (!name) {
      setError("Enter a name for your workspace.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { orgId } = await trpc.org.create.mutate({ name });
      // `next` comes from the page, which already validated it is same-site.
      // Otherwise straight into the one guided setup (welcome), not the long checklist.
      // Keep the button disabled while the next page loads.
      router.push(next ?? `/orgs/${orgId}/welcome`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form action={onSubmit} className="flex flex-col gap-3 rounded-md border border-line p-4">
      <h2 className="font-semibold">{firstRun ? "Create your workspace" : "Create another workspace"}</h2>
      <label className="flex flex-col gap-1 text-sm">
        Workspace name
        <input
          name="name"
          required
          maxLength={120}
          autoComplete="organization"
          autoFocus={firstRun}
          aria-describedby="org-name-hint"
          className={inputCls}
        />
        <span id="org-name-hint" className="text-xs text-muted">Usually your business name, for example &ldquo;Peachtree Roofing&rdquo;.</span>
      </label>
      <ErrorText message={error} />
      <button disabled={busy} className={`${buttonCls} self-start`}>{busy ? "Creating…" : "Create workspace"}</button>
    </form>
  );
}
