import { createHash } from "node:crypto";
import pino from "pino";
import { redactText } from "./security/secrets";

/** Structured JSON logger. Secrets and tokens are redacted by path; PII is scrubbed by value. */
/** Field names that hold credentials, at any depth up to three levels. */
const SECRET_FIELD_LIST = ["password", "token", "accessToken", "refreshToken", "access_token", "refresh_token", "id_token", "apiKey", "secret", "secretCiphertext", "secret_ciphertext", "tokens", "authorization", "bearer"];
const SECRET_FIELDS = new Set(SECRET_FIELD_LIST.map((f) => f.toLowerCase()));
export const REDACT_PATHS = [
  ...SECRET_FIELD_LIST,
  ...SECRET_FIELD_LIST.map((f) => `*.${f}`),
  ...SECRET_FIELD_LIST.map((f) => `*.*.${f}`),
  "headers.cookie",
  "headers.authorization",
];

/** Field names that carry message content or counterparties (G8): redacted wherever they appear. */
const PII_FIELDS = new Set(["body", "content", "text", "subject", "to", "from", "sender", "recipients", "email", "address", "html", "raw", "phone", "customerPhone", "name", "customerName", "fullName"]);

/** Our own error classes: their messages are authored by us and carry no third-party data. */
const SAFE_ERROR_NAMES = new Set(["AppError", "ToolError", "SuppressedRecipient", "MailBlocked", "DispatchUncertain", "DispatchFailed", "DuplicateDispatch", "AuthorizationInvalid", "ComplianceBlocked", "InvalidTenantError", "SmsRegistrationBlocked"]);

/** Compact tokens only: ids, enum names, codes, ISO timestamps, short paths. Whitespace-bearing free text never qualifies. */
const SAFE_TOKEN = /^[A-Za-z0-9_.:@/+\-[\]#=,]{0,120}$/;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?<![A-Za-z0-9])(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;

/**
 * Deep-scrubs a log object (G8): values under PII field names are replaced, and
 * email addresses inside any remaining string are masked. Ids, counts, enum
 * names and timestamps pass through untouched. Returns a copy; never mutates.
 */
export function scrubPii(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactText(value.replace(EMAIL_RE, "[email]").replace(PHONE_RE, "[phone]"));
  if (typeof value !== "object") return value;
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => scrubPii(v, seen));
  if (value instanceof Error) {
    const cause = (value as { cause?: unknown }).cause;
    const code = (value as { code?: unknown }).code;
    return {
      name: value.name,
      // STRUCTURAL, not regex: only our own error classes (whose messages are written for users/operators) keep their text. Any other error
      // (a database driver, a provider SDK, a network library) can embed row data, request bodies, names or credentials in its message, so the
      // text is withheld and replaced by an opaque fingerprint that still lets identical failures be correlated. Pattern scrubbing below is a
      // second layer only. pg `detail`, `where`, `parameters` and similar properties are never read.
      message: SAFE_ERROR_NAMES.has(value.name) ? scrubPii(value.message, seen) : `[withheld:${createHash("sha256").update(value.message).digest("hex").slice(0, 10)}]`,
      ...(typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? { code } : {}),
      cause: cause === undefined ? undefined : scrubPii(cause, seen),
      stack: undefined,
    };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = PII_FIELDS.has(k) || SECRET_FIELDS.has(k.toLowerCase()) ? "[REDACTED]" : scrubPii(v, seen);
  }
  return out;
}

/**
 * Structural second layer applied to EMITTED log lines only: any string that is not a compact token (id, enum, code, timestamp, path) is free text and may
 * carry names, addresses or identifiers no pattern can recognise, so it is replaced by an opaque fingerprint. Pattern scrubbing (scrubPii) stays as the first layer.
 */
export function withholdFreeText(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return SAFE_TOKEN.test(value) || /^\[(withheld|text):[0-9a-f]{10}\]$/.test(value) ? value : `[text:${createHash("sha256").update(value).digest("hex").slice(0, 10)}]`;
  if (value === null || typeof value !== "object" || depth > 6) return value;
  if (Array.isArray(value)) return value.map((v) => withholdFreeText(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = k === "msg" ? v : withholdFreeText(v, depth + 1);
  return out;
}

export function makeLogger(destination?: pino.DestinationStream) {
  return pino(
    {
      level: process.env.LOG_LEVEL ?? "info",
      base: { service: "workforce-os" },
      redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
      formatters: {
        log(obj) {
          return withholdFreeText(scrubPii(obj)) as Record<string, unknown>;
        },
      },
    },
    destination,
  );
}

export const logger = makeLogger();
