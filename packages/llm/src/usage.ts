import type OpenAI from "openai";
import type { LLMUsage } from "@charivo/core";

/**
 * Reports what a completion cost. A failing listener is logged and never costs
 * the caller a reply that has already been paid for.
 */
export function reportUsage(
  onUsage: ((usage: LLMUsage) => void | Promise<void>) | undefined,
  requestedModel: string,
  completion: Pick<OpenAI.ChatCompletion, "model" | "usage">,
): void {
  const usage = onUsage && toLLMUsage(requestedModel, completion);
  if (!usage) return;

  try {
    // Not awaited, so a slow listener cannot delay the reply. An unhandled
    // rejection would end a Node process.
    Promise.resolve(onUsage(usage)).catch(logListenerError);
  } catch (error) {
    logListenerError(error);
  }
}

/** The SDK types promise numbers; a gateway may send none, so they are checked. */
function toLLMUsage(
  requestedModel: string,
  { model, usage }: Pick<OpenAI.ChatCompletion, "model" | "usage">,
): LLMUsage | undefined {
  const input = usage?.prompt_tokens;
  const total = usage?.total_tokens;
  if (typeof input !== "number" || typeof total !== "number") return undefined;

  const cached = usage?.prompt_tokens_details?.cached_tokens;
  return {
    model: model || requestedModel,
    inputTokens: input,
    // Not `completion_tokens`: Gemini leaves thinking tokens out of it and
    // counts them only in the total, while billing them as output.
    outputTokens: total - input,
    ...(typeof cached === "number" ? { cachedInputTokens: cached } : {}),
  };
}

function logListenerError(error: unknown): void {
  console.error("LLM usage listener failed:", error);
}
