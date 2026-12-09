export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="mx-auto flex max-w-md flex-col gap-4 py-16">
      <h1 className="text-display font-semibold">We can&apos;t find that page</h1>
      <p className="text-lg text-muted">The link may be old, or you may not have access to it.</p>
      <a className="inline-flex min-h-11 items-center self-start font-medium text-accent underline underline-offset-4" href="/orgs">Go to your workspaces</a>
    </div>
  );
}
