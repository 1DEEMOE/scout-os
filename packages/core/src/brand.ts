/**
 * Public product name used in emails and other server copy.
 * The web app mirrors these strings in apps/web/src/brand.ts.
 * Internal identifiers stay @wos/*, WOS_*, and wos_*.
 */
export const PRODUCT_NAME = "Nodwright";
export const PRODUCT_WORDMARK = "nodwright";
export const PRODUCT_TAGLINE = "AI does the work. You give the nod.";

/** Lead-finding employee. The stored agent kind remains "scout". */
export const LEAD_FINDER_LABEL = "Lead Finder";
/** Plan label. The stored plan id and Stripe map value remain "scout_pro". */
export const PRO_PLAN_LABEL = "Pro";

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function publicOrigin(origin?: string | null): string {
  const raw = (origin ?? process.env.BETTER_AUTH_URL ?? "").trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(raw)) return "";
  return escapeText(raw).replace(/"/g, "&quot;");
}

/**
 * HTML alternative for platform mail. The logo is the approved light lockup.
 * Signal lime is not used as text. When no public origin is configured, the
 * wordmark is set in text so the message still names the product.
 */
export function brandEmailHtml(text: string, origin?: string | null): string {
  const base = publicOrigin(origin);
  const logo = base
    ? `<img src="${base}/brand/logo-horizontal-light.png" alt="${PRODUCT_WORDMARK}" width="214" height="68" style="display:block;border:0;height:68px;width:214px" />`
    : `<p style="margin:0;font-family:Outfit,Segoe UI,sans-serif;font-size:22px;font-weight:600;letter-spacing:0.08em;color:#0B1F17">${PRODUCT_WORDMARK}</p>`;
  const body = escapeText(text).replace(/\n/g, "<br>");
  return `<!doctype html><html><body style="margin:0;background:#F7F6F2;color:#0B1F17;font-family:Outfit,Segoe UI,sans-serif">
<div style="max-width:560px;margin:0 auto;padding:32px 24px">
${logo}
<div style="margin-top:24px;font-size:16px;line-height:1.5;color:#0B1F17">${body}</div>
<p style="margin-top:32px;font-size:14px;line-height:1.5;color:#0B1F17">${escapeText(PRODUCT_TAGLINE)}</p>
</div>
</body></html>`;
}
