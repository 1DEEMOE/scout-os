import type { Metadata } from "next";
import { LEGAL_DRAFT, PRIVACY_DRAFT } from "@/legal/draft";

export const metadata: Metadata = {
  title: PRIVACY_DRAFT.title,
  robots: LEGAL_DRAFT.robots,
};

export default function PrivacyDraftPage() {
  return (
    <article className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-16">
      <p className="rounded-md border border-warn/50 bg-warn/10 px-4 py-3 text-sm font-medium">{LEGAL_DRAFT.banner}</p>
      <h1 className="text-display font-semibold">Privacy</h1>
      <p className="leading-relaxed text-muted">
        A counsel-reviewed privacy notice will replace this draft before launch. Until then this page only lists the kinds of providers the product can be configured to call. It does not name a legal entity, a contact address, or a retention period.
      </p>
      <h2 className="text-xl font-semibold">Providers the product can be configured to use</h2>
      <ul className="flex flex-col gap-3 leading-relaxed">
        {PRIVACY_DRAFT.subprocessors.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="text-sm leading-relaxed text-muted">
        <a className="font-medium text-accent underline underline-offset-4" href="/trust">How decisions are kept</a>
        {" · "}
        <a className="font-medium text-accent underline underline-offset-4" href="/legal/terms">Terms (draft)</a>
      </p>
    </article>
  );
}
