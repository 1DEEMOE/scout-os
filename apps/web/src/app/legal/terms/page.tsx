import type { Metadata } from "next";
import { LEGAL_DRAFT, TERMS_DRAFT } from "@/legal/draft";

export const metadata: Metadata = {
  title: TERMS_DRAFT.title,
  robots: LEGAL_DRAFT.robots,
};

export default function TermsDraftPage() {
  return (
    <article className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-16">
      <p className="rounded-md border border-warn/50 bg-warn/10 px-4 py-3 text-sm font-medium">{LEGAL_DRAFT.banner}</p>
      <h1 className="text-display font-semibold">Terms</h1>
      <ul className="flex flex-col gap-3 leading-relaxed">
        {TERMS_DRAFT.points.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="text-sm leading-relaxed text-muted">
        <a className="font-medium text-accent underline underline-offset-4" href="/legal/privacy">Privacy (draft)</a>
        {" · "}
        <a className="font-medium text-accent underline underline-offset-4" href="/pricing">Plans</a>
      </p>
    </article>
  );
}
