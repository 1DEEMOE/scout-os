/**
 * Contact normalization for identity keys. Stricter than speed/sms.normalizePhone on purpose: an identity key must
 * not be built from a guess. Differences from the legacy helper are listed in docs/plans/phase1-signal-verification.md.
 *
 * PHONE: E.164 only. A national-format number is accepted only when the caller names the default region (Phase 1
 * supports "US", i.e. NANP +1). No "00" international prefix guessing, no extensions, no letters.
 *
 * EMAIL (policy "email-strict-v1", fixed BEFORE any persistent contact key exists):
 *   - STRICT IDENTITY form (this function): trimmed; the LOCAL PART IS PRESERVED EXACTLY, including case (RFC 5321 s2.4:
 *     local parts are case-sensitive, so John@x and john@x are not assumed to be one mailbox); the DOMAIN is
 *     case-insensitive and is lower-cased and converted to ASCII (punycode) through the WHATWG URL parser (UTS #46).
 *     Plus-addressing and provider aliases are NOT stripped (user+tag@x may be a distinct mailbox).
 *   - CANDIDATE form (`candidateForm`): additionally case-folds the local part. Used ONLY to find POTENTIAL duplicates
 *     (see contact-key.ts candidateKey). A candidate match never establishes an identity relationship.
 *   - SUPPRESSION: conservative; a suppression for any case variant must block all of them (suppressionKeys).
 * Unsupported forms are rejected, not normalized: internationalized LOCAL parts (SMTPUTF8), quoted local parts,
 * comments, display names and IP-literal domains. Changing this policy later would change every persisted contact key
 * and would require key migration or rotation; that is why it is decided now.
 */
import { domainToASCII } from "node:url";
import { reject } from "./errors";

const canonicalBrand = Symbol("wos.canonicalContact");

export type ContactKind = "phone" | "email";

/** A normalized contact. Only the normalizers in this file can create one, so a key can never be derived from raw input. */
export class CanonicalContact {
  readonly kind: ContactKind;
  readonly value: string;
  /** @internal */ readonly [canonicalBrand] = true;
  private constructor(kind: ContactKind, value: string) { this.kind = kind; this.value = value; Object.freeze(this); }
  /** @internal */ static make(kind: ContactKind, value: string): CanonicalContact { return new CanonicalContact(kind, value); }
  /** Never reveals the value. */
  toJSON(): string { return `[CanonicalContact:${this.kind}]`; }
  toString(): string { return this.toJSON(); }
}
export const isCanonicalContact = (x: unknown): x is CanonicalContact => x instanceof CanonicalContact && (x as unknown as Record<symbol, unknown>)[canonicalBrand] === true;

export interface PhoneOptions { defaultRegion?: "US" }

export function normalizePhone(raw: string, opts: PhoneOptions = {}): CanonicalContact {
  if (typeof raw !== "string" || raw.length > 40) return reject("invalid_phone");
  const s = raw.trim();
  // Allowed separators only; letters (vanity numbers, "x123" extensions), a second '+', or a '+' not first are invalid.
  if (!/^\+?[0-9 ().-]+$/.test(s)) return reject("invalid_phone");
  const hasPlus = s.startsWith("+");
  const digits = s.replace(/[^0-9]/g, "");
  if (hasPlus) {
    if (!/^[1-9][0-9]{7,14}$/.test(digits)) return reject("invalid_phone");
    if (digits.startsWith("1") && !nanp(digits.slice(1))) return reject("invalid_phone");
    return CanonicalContact.make("phone", `+${digits}`);
  }
  if (digits.startsWith("00")) return reject("ambiguous_phone"); // "00" is an exit code in many countries
  if (opts.defaultRegion !== "US") return reject("ambiguous_phone");
  if (digits.length === 10 && nanp(digits)) return CanonicalContact.make("phone", `+1${digits}`);
  if (digits.length === 11 && digits.startsWith("1") && nanp(digits.slice(1))) return CanonicalContact.make("phone", `+${digits}`);
  return reject("invalid_phone");
}

/** NANP: area code and exchange begin with 2-9; N11 area codes and exchanges are service codes, not subscribers. */
function nanp(ten: string): boolean {
  if (!/^[2-9][0-9]{2}[2-9][0-9]{2}[0-9]{4}$/.test(ten)) return false;
  return ten.slice(1, 3) !== "11" && ten.slice(4, 6) !== "11";
}

const ATEXT = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+$/; // RFC 5322 atext (case preserved)
export function normalizeEmail(raw: string): CanonicalContact {
  if (typeof raw !== "string" || raw.length > 320) return reject("invalid_email");
  const s = raw.trim();
  if (s.length === 0 || s.length > 254) return reject("invalid_email");
  // eslint-disable-next-line no-control-regex -- control characters must be rejected
  if (/[\s\u0000-\u001f\u007f<>(),;:"\\[\]]/.test(s)) return reject("unsupported_email"); // display names, quoting, comments, literals, whitespace
  const at = s.indexOf("@");
  if (at <= 0 || at !== s.lastIndexOf("@")) return reject("invalid_email");
  const local = s.slice(0, at); // case preserved (strict identity form)
  const domainRaw = s.slice(at + 1);
  // eslint-disable-next-line no-control-regex -- ASCII range test
  if (/[^\u0000-\u007f]/.test(local)) return reject("unsupported_email"); // SMTPUTF8 local parts
  if (local.length > 64) return reject("invalid_email");
  const labels = local.split(".");
  if (labels.some((l) => l.length === 0 || !ATEXT.test(l))) return reject("invalid_email");
  const domain = toAsciiDomain(domainRaw);
  return CanonicalContact.make("email", `${local}@${domain}`);
}

function toAsciiDomain(d: string): string {
  if (d.length === 0 || /^\[/.test(d)) return reject("unsupported_email");
  const ascii = domainToASCII(d.normalize("NFC"));
  if (ascii === "" || ascii.length > 253) return reject("invalid_email");
  const parts = ascii.split(".");
  if (parts.length < 2) return reject("invalid_email");
  for (const p of parts) if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(p) && !/^xn--[a-z0-9-]{1,59}$/.test(p)) return reject("invalid_email");
  if (/^[0-9]+$/.test(parts[parts.length - 1]!)) return reject("invalid_email"); // all-numeric TLD: an IPv4-looking host
  return ascii;
}

/**
 * CANDIDATE form: the strict value with the local part case-folded (domain is already lower-case). For POTENTIAL
 * duplicate detection only; it is deliberately a plain string, not a CanonicalContact, so it cannot be fed to
 * contactKey() and silently become an identity key. Phones have no case: the candidate form is the strict value.
 */
export function candidateForm(c: CanonicalContact): string {
  if (!isCanonicalContact(c)) return reject("invalid_key_material");
  if (c.kind === "phone") return c.value;
  const at = c.value.lastIndexOf("@");
  return `${c.value.slice(0, at).toLowerCase()}${c.value.slice(at)}`;
}
