/**
 * Private-staging recipient allow-list (WOS_MAIL_ALLOWED_RECIPIENTS), the single parser for the mail layer. Mirrors parseAllowList in
 * apps/web/src/server/staging-forbidden.ts (a test keeps the two in agreement). Every entry must be ONE plain mailbox; any malformed entry makes the
 * whole list invalid, and an invalid list delivers to nobody (fail closed) instead of being "interpreted".
 */
export const MAX_ALLOW_LIST = 10;
const MAILBOX = /^[a-z0-9._%+-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export interface AllowList { /** false when the variable is not set at all (no restriction requested) */ configured: boolean; list: string[]; invalid: string[] }

export function parseRecipientAllowList(raw: string | undefined): AllowList {
  if (raw === undefined) return { configured: false, list: [], invalid: [] };
  const tokens = raw.trim() === "" ? [] : raw.split(",").map((x) => x.trim());
  const invalid = tokens.filter((t) => t.length > 254 || !MAILBOX.test(t));
  return { configured: true, list: tokens.filter((t) => !invalid.includes(t)).map((t) => t.toLowerCase()), invalid: tokens.length > MAX_ALLOW_LIST ? [...invalid, `(more than ${MAX_ALLOW_LIST} entries)`] : invalid };
}

/** True only for ONE plain mailbox: no display name, angle brackets, comma, semicolon, whitespace or control characters. */
export const isSingleMailbox = (to: string): boolean => to.length <= 254 && MAILBOX.test(to.trim()) && to.trim() === to;

export const isStaging = (env: Record<string, string | undefined>): boolean => (env.WOS_DEPLOY_ENV ?? "").trim().toLowerCase() === "staging";

/**
 * May this recipient receive mail? On staging a missing list means NOBODY (fail closed), so a process that forgot the variable cannot send. Elsewhere a missing
 * list changes nothing. A configured list with ANY invalid entry delivers to nobody. The recipient itself must be a single plain mailbox.
 */
export function recipientPermitted(to: string, env: Record<string, string | undefined>): boolean {
  const al = parseRecipientAllowList(env.WOS_MAIL_ALLOWED_RECIPIENTS);
  if (!al.configured) return !isStaging(env);
  if (al.invalid.length > 0) return false;
  return isSingleMailbox(to) && al.list.includes(to.trim().toLowerCase());
}
