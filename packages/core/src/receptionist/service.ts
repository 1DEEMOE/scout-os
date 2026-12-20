import { eq } from "drizzle-orm";
import { organizations, tasks, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { requireFlag } from "../features/flags";
import { readOrgJson, writeOrgJson } from "../features/memory";
import { logger } from "../logger";
import { ANY_ROLE, inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { ingestLeadCore } from "../speed/service";
import { normalizePhone } from "../speed/sms";

/**
 * AI receptionist (flag: ai_receptionist, default OFF): drafts a reply to a
 * customer message sitting in the inbox. It DRAFTS and nothing else — no
 * reply ever leaves without a person approving the tier-2 card that
 * queueCustom files, and the send itself still passes the consent/STOP/
 * quiet-hours choke point like any other text.
 *
 * The model is a port. Default is the deterministic local drafter
 * (WOS_MOCK_MODE=1 or WOS_RECEPTIONIST_PROVIDER=mock). A live provider is
 * any OpenAI-compatible chat-completions endpoint, enabled only when ALL of
 * these are set (missing one → feature stays off, never half-live):
 *   WOS_RECEPTIONIST_PROVIDER=openai-compatible
 *   WOS_RECEPTIONIST_API_KEY=…      (secret — never logged, never in metadata)
 *   WOS_RECEPTIONIST_BASE_URL=…     (https only; plaintext is refused)
 *   WOS_RECEPTIONIST_MODEL=…
 * Grounding is enforced in code, not by prompting: a draft that invents a
 * price ($…) or still contains {placeholders} is rejected and audited before
 * it is stored, so the card a person approves can never quote a number the
 * business didn't write — no matter which provider is wired in.
 *
 * Interim store: 'rxn:<taskId>' until proposed 0051_chat_receptionist.sql
 * is reviewed.
 */

const draftScope = (taskId: string) => `rxn:${taskId}`;

const DRAFT_BODY_MAX = 500;
/** A price the business never wrote. */
const INVENTED_PRICE = /\$\s?\d/;
/** An unfilled template slot the model failed to ground. */
const UNFILLED_PLACEHOLDER = /\{[A-Za-z_][A-Za-z0-9_]*\}/;

export interface ReceptionistDraftInput {
  /** What the customer wrote. */
  body: string;
  customerName?: string;
  businessName: string;
  timezone: string;
}

export interface ReceptionistProvider {
  readonly name: string;
  readonly mock: boolean;
  draft(input: ReceptionistDraftInput): Promise<{ body: string }>;
}

/** Deterministic local drafter for WOS_RECEPTIONIST_PROVIDER=mock and tests. */
export function mockReceptionistProvider(): ReceptionistProvider {
  return {
    name: "mock",
    mock: true,
    async draft(input) {
      const who = input.customerName ? ` ${input.customerName}` : "";
      const echo = input.body.length > 120 ? `${input.body.slice(0, 117)}…` : input.body;
      return {
        body: `Hi${who}, thanks for messaging ${input.businessName}. We got your note — "${echo}" — and a person will reply here shortly.`,
      };
    },
  };
}

let providerForTests: ReceptionistProvider | undefined;
let fetchForTests: ChatFetchLike | undefined;

/** Test hook. */
export function setReceptionistProviderForTests(p: ReceptionistProvider | undefined): void {
  providerForTests = p;
}

/** Test hook: intercepts the live provider's HTTP calls. */
export function setReceptionistFetchForTests(f: ChatFetchLike | undefined): void {
  fetchForTests = f;
}

/** Test hook. */
export function resetReceptionistProviders(): void {
  providerForTests = undefined;
  fetchForTests = undefined;
}

type ChatFetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** What the model may say. Code re-checks all of this after the call; the prompt only lowers the rejection rate. */
const SYSTEM_PROMPT = `You draft a short reply from a local service business to a customer's message. Rules you must not break:
- At most 400 characters, one warm plain-text paragraph.
- Never state or invent a price, fee, discount, or dollar amount.
- Never promise a specific date or time — say a person will confirm shortly.
- No placeholders, no bracketed slots, no template markers.
- Only use facts given below: the business name, the customer's name, and what the customer wrote.`;

/**
 * Live provider: any OpenAI-compatible chat-completions endpoint.
 * UNVERIFIED against a live endpoint: tested only with an injected fake fetch.
 */
export class OpenAiCompatibleReceptionist implements ReceptionistProvider {
  readonly name = "openai-compatible";
  readonly mock = false;

  constructor(
    private readonly cfg: { apiKey: string; baseUrl: string; model: string },
    private readonly fetchImpl: ChatFetchLike = fetch as unknown as ChatFetchLike,
  ) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl?: ChatFetchLike): OpenAiCompatibleReceptionist | null {
    if (env.WOS_RECEPTIONIST_PROVIDER?.trim() !== "openai-compatible") return null;
    const apiKey = env.WOS_RECEPTIONIST_API_KEY?.trim();
    const baseUrl = env.WOS_RECEPTIONIST_BASE_URL?.trim().replace(/\/+$/, "");
    const model = env.WOS_RECEPTIONIST_MODEL?.trim();
    if (!apiKey || !baseUrl || !model) return null; // incomplete config → off, never half-live
    if (!/^https:\/\//.test(baseUrl)) return null; // refuse to send customer text over plaintext
    return new OpenAiCompatibleReceptionist({ apiKey, baseUrl, model }, fetchImpl);
  }

  async draft(input: ReceptionistDraftInput): Promise<{ body: string }> {
    const res = await this.fetchImpl(`${this.cfg.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.cfg.apiKey}` },
      body: JSON.stringify({
        model: this.cfg.model,
        temperature: 0.3,
        max_tokens: 220,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              `Business: ${input.businessName}`,
              `Customer name: ${input.customerName ?? "unknown"}`,
              `Customer timezone: ${input.timezone}`,
              `Customer wrote: ${input.body}`,
            ].join("\n"),
          },
        ],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json().catch(() => ({}))) as { choices?: { message?: { content?: unknown } }[] };
    if (!res.ok) throw new AppError("VALIDATION", `The receptionist provider failed (HTTP ${res.status}). Try again, or write the reply yourself.`);
    const body = data.choices?.[0]?.message?.content;
    if (typeof body !== "string" || !body.trim()) throw new AppError("VALIDATION", "The receptionist provider returned no text. Try again, or write the reply yourself.");
    return { body };
  }
}

function receptionistProvider(): ReceptionistProvider | null {
  if (providerForTests) return providerForTests;
  if (process.env.WOS_MOCK_MODE === "1" || process.env.WOS_RECEPTIONIST_PROVIDER === "mock") return mockReceptionistProvider();
  return OpenAiCompatibleReceptionist.fromEnv(process.env, fetchForTests);
}

export interface ReceptionistDraft {
  v: 1;
  taskId: string;
  body: string;
  provider: string;
  status: "draft" | "queued";
  approvalId?: string;
  createdBy: string;
  createdAt: string;
}

async function businessName(tx: Tx, tenantId: string): Promise<string> {
  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, tenantId));
  return org?.name ?? "";
}

async function loadTask(tx: Tx, tenantId: string, taskId: string) {
  const [row] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
  if (!row || row.tenantId !== tenantId) throw new AppError("NOT_FOUND", "That inbox item doesn't exist.");
  return row;
}

/**
 * Draft a reply to the customer message on an inbox task. Re-drafting
 * replaces a standing draft (latest wins); a draft already queued for
 * approval is locked so two cards can't point at the same reply.
 */
export async function draftReceptionistReply(input: { actorUserId: string; orgId: string; taskId: string }): Promise<ReceptionistDraft> {
  const result = await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "receptionist.draft");
    await requireFlag(tx, "ai_receptionist");
    const task = await loadTask(tx, input.orgId, input.taskId);
    const taskInput = (task.input ?? {}) as { body?: unknown; phone?: unknown; name?: unknown; timezone?: unknown };
    const customerBody = typeof taskInput.body === "string" ? taskInput.body.trim() : "";
    if (!customerBody) throw new AppError("VALIDATION", "That inbox item has no customer message to answer.");

    const existing = await readOrgJson<ReceptionistDraft>(tx, draftScope(task.id));
    if (existing?.status === "queued") throw new AppError("CONFLICT", "A reply is already waiting for approval on this conversation.");

    const provider = receptionistProvider();
    if (!provider) {
      throw new AppError("VALIDATION", "No receptionist provider is configured. Set WOS_RECEPTIONIST_PROVIDER=mock to try it locally.");
    }

    const drafted = (await provider.draft({
      body: customerBody.slice(0, 1000),
      customerName: typeof taskInput.name === "string" ? taskInput.name.slice(0, 80) : undefined,
      businessName: await businessName(tx, input.orgId),
      timezone: typeof taskInput.timezone === "string" ? taskInput.timezone : "America/New_York",
    })).body.trim().slice(0, DRAFT_BODY_MAX);

    if (!drafted) throw new AppError("VALIDATION", "The provider returned an empty draft.");
    const ungrounded = INVENTED_PRICE.test(drafted) ? ("invented_price" as const) : UNFILLED_PLACEHOLDER.test(drafted) ? ("unfilled_placeholder" as const) : null;
    if (ungrounded) return { ok: false as const, reason: ungrounded, provider: provider.name };

    const draft: ReceptionistDraft = {
      v: 1,
      taskId: task.id,
      body: drafted,
      provider: provider.name,
      status: "draft",
      createdBy: input.actorUserId,
      createdAt: new Date().toISOString(),
    };
    await writeOrgJson(tx, input.orgId, draftScope(task.id), draft, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "receptionist.draft.created",
      target: `task:${task.id}`,
      tier: 1,
      outcome: "success",
      metadata: { provider: provider.name, mock: provider.mock },
    });
    logger.info({ tenantId: input.orgId, taskId: task.id, provider: provider.name }, "receptionist draft stored");
    return { ok: true as const, draft };
  });

  // A denial must survive: record it in its own committed transaction, then
  // refuse. (Rolling it back with the draft would hide the model's miss.)
  if (!result.ok) {
    await inOrg(input.orgId, (tx) =>
      recordAudit(tx, {
        tenantId: input.orgId,
        actorType: "user",
        actorId: input.actorUserId,
        action: "receptionist.draft.rejected",
        target: `task:${input.taskId}`,
        tier: 2,
        outcome: "denied",
        metadata: { provider: result.provider, reason: result.reason },
      }),
    );
    throw new AppError("CONFLICT", "The draft invented a price or left a placeholder unfilled. It was discarded — write the reply yourself.");
  }
  return result.draft;
}

export async function getReceptionistDraft(input: { actorUserId: string; orgId: string; taskId: string }): Promise<ReceptionistDraft | null> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "receptionist.read");
    await requireFlag(tx, "ai_receptionist");
    await loadTask(tx, input.orgId, input.taskId);
    return readOrgJson<ReceptionistDraft>(tx, draftScope(input.taskId));
  });
}

/**
 * Hand the draft to the existing reply path: ingestLead with a customBody
 * files the same tier-2 'speed.send_message' card any human-written reply
 * gets. Consent, STOP and quiet hours are enforced when the card is
 * approved, not here — a draft is never an authorization to send.
 */
export async function sendReceptionistDraft(input: { actorUserId: string; orgId: string; taskId: string }): Promise<{ approvalId: string }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "receptionist.send");
    await requireFlag(tx, "ai_receptionist");
    const task = await loadTask(tx, input.orgId, input.taskId);
    const draft = await readOrgJson<ReceptionistDraft>(tx, draftScope(task.id));
    if (!draft || draft.status !== "draft") {
      throw new AppError("CONFLICT", draft?.status === "queued" ? "That reply is already waiting for approval." : "Draft a reply first.");
    }
    const taskInput = (task.input ?? {}) as { phone?: unknown; name?: unknown; timezone?: unknown };
    const phone = typeof taskInput.phone === "string" ? normalizePhone(taskInput.phone) : null;
    if (!phone) throw new AppError("VALIDATION", "There's no phone number on this conversation to reply to.");

    const lead = await ingestLeadCore(tx, input.orgId, input.actorUserId, {
      source: "sms",
      externalKey: draftScope(task.id),
      name: typeof taskInput.name === "string" ? taskInput.name : "",
      phone,
      timezone: typeof taskInput.timezone === "string" ? taskInput.timezone : "America/New_York",
      purpose: "first_response",
      customBody: draft.body,
      businessName: await businessName(tx, input.orgId),
    });
    if (lead.outcome !== "queued" || !lead.approvalId) {
      throw new AppError("CONFLICT", "That conversation already has a reply in flight.");
    }

    const queued: ReceptionistDraft = { ...draft, status: "queued", approvalId: lead.approvalId };
    await writeOrgJson(tx, input.orgId, draftScope(task.id), queued, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "receptionist.reply.queued",
      target: `approval:${lead.approvalId}`,
      tier: 2,
      outcome: "success",
      metadata: { taskId: task.id, provider: draft.provider },
    });
    logger.info({ tenantId: input.orgId, taskId: task.id, approvalId: lead.approvalId }, "receptionist draft queued for approval");
    return { approvalId: lead.approvalId };
  });
}
