import type { ModelRouter } from "../engine/router";
import { logger } from "../logger";

export interface DraftRequest {
  purpose: "reply" | "summary";
  tenantId: string;
  prompt: string;
  /** Used when no mock model is opted in. */
  fallback: string;
}

export interface DraftText {
  text: string;
  provider: string;
  mock: true;
}

/**
 * Sandbox drafter. A mock ModelRouter is used only when the caller opts in
 * with WOS_BATCH3_USE_MOCK_MODEL=1. A non-mock router is never called: this
 * batch does not construct an Anthropic client and does not spend a live key.
 */
export async function draftWithModel(router: ModelRouter | null | undefined, input: DraftRequest): Promise<DraftText> {
  const fallback = input.fallback.replace(/\s+/g, " ").trim().slice(0, 500);
  if (router && !router.isMock) {
    logger.info({ tenantId: input.tenantId, purpose: input.purpose, feature: "batch3" }, "refused a live model call");
    return { text: fallback, provider: "sandbox", mock: true };
  }
  if (router?.isMock && process.env.WOS_BATCH3_USE_MOCK_MODEL === "1") {
    const res = await router.complete({
      purpose: input.purpose === "summary" ? "summarize" : "plan",
      tenantId: input.tenantId,
      system: "Draft a short shop note. Do not promise a price. Do not say a message was delivered.",
      messages: [{ role: "user", content: input.prompt.slice(0, 1500) }],
      maxTokens: 200,
    });
    const text = (res.text || fallback).replace(/\s+/g, " ").trim().slice(0, 500);
    return { text, provider: res.provider, mock: true };
  }
  return { text: fallback, provider: "sandbox", mock: true };
}
