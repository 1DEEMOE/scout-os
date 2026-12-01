import { suppressCommercialRecipient } from "@wos/core";

export const dynamic = "force-dynamic";

function page(ok: boolean): Response {
  const body = ok
    ? "You are unsubscribed from commercial email from this workspace. This page is not a legal notice."
    : "That unsubscribe link is not valid.";
  const html = `<!doctype html><html><head><meta name="robots" content="noindex"><title>Unsubscribe</title></head><body><p>${body}</p></body></html>`;
  return new Response(html, { status: ok ? 200 : 400, headers: { "content-type": "text/html; charset=utf-8" } });
}

async function run(token: string | null): Promise<Response> {
  if (!token) return page(false);
  const result = await suppressCommercialRecipient(token);
  return page(result.ok);
}

export async function GET(req: Request) {
  return run(new URL(req.url).searchParams.get("token"));
}

/** List-Unsubscribe-Post one-click. The token is in the query string. */
export async function POST(req: Request) {
  return run(new URL(req.url).searchParams.get("token"));
}
