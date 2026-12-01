import { Empty, PageTitle } from "../../ui";

/** Shown when a batch 3 flag is off. The API returns not-found in the same case. */
export function Batch3Off({ title, flag, detail }: { title: string; flag: string; detail: string }) {
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub={detail}>{title}</PageTitle>
      <Empty>
        This is turned off. An owner turns it on by setting <code className="font-mono">{flag}=1</code> on the server. Nothing here sends, charges, or calls a live account.
      </Empty>
    </div>
  );
}
