// One model call that picks among numbered options, for every game's LLM
// player. This is the one game module that holds the key and makes the
// network call; the key is injected by `main.ts`. A call resolves to the
// parsed reply or to a fixed failure label, and no provider text or key ever
// reaches a label or the console.

export const LLM_PLAYER_MODEL = "gpt-5.6-terra";
export const LLM_PLAYER_TIMEOUT_MS = 6_000;
export const LLM_PLAYER_MAX_COMPLETION_TOKENS = 150;
export const MAX_LLM_CALLS_PER_TASK = 8;
export const MAX_LLM_CALLS_PER_PROCESS = 60;

const CHAT_COMPLETIONS_URL = "https://api.openai.com/v1/chat/completions";

/** Shared by every task's chooser in one process, whatever the game. */
export interface LlmProcessBudget {
  calls: number;
}

export interface LlmPlayerUsage {
  llmCalls: number;
  tokens: number;
}

export interface LlmChoiceRequest {
  systemPrompt: string;
  /** A static schema with an integer `choice` from 1. */
  responseFormat: unknown;
  userMessage: string;
  /** How many options the user message numbers; `choice` must be one of them. */
  optionCount: number;
  signal: AbortSignal;
}

/** `choice` is checked; any other field is the caller's to read or ignore. */
export type LlmReply = { choice: number } & Record<string, unknown>;

export type LlmChoiceResult = { reply: LlmReply } | { failed: string };

export interface LlmChooser {
  choose(request: LlmChoiceRequest): Promise<LlmChoiceResult>;
  usage(): LlmPlayerUsage;
}

export interface LlmChooserOptions {
  apiKey: string;
  fetch: typeof fetch;
  processBudget: LlmProcessBudget;
  /** What one task plays, for the usage log: "board", "deck". */
  noun: string;
}

interface ChatCompletion {
  choices?: {
    finish_reason?: unknown;
    message?: { content?: unknown; refusal?: unknown };
  }[];
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
  };
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** One chooser per task: the per-task cap and the usage are counted per chooser. */
export function createLlmChooser(options: LlmChooserOptions): LlmChooser {
  const { apiKey, processBudget, noun } = options;
  const fetchImpl = options.fetch;
  let llmCalls = 0;
  let tokens = 0;

  // Resolves to the parsed response body, or to a fixed failure label.
  async function post(
    body: unknown,
    signal: AbortSignal,
  ): Promise<{ json: unknown } | { failed: string }> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, LLM_PLAYER_TIMEOUT_MS);
    const onAbort = () => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    // The caught error is never read: it may carry the provider's text.
    const failure = (otherwise: string) => ({
      failed: timedOut ? "timeout" : signal.aborted ? "aborted" : otherwise,
    });
    try {
      let response: Response;
      try {
        response = await fetchImpl(CHAT_COMPLETIONS_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch {
        return failure("network error");
      }
      if (!response.ok) return { failed: `HTTP ${response.status}` };
      try {
        return { json: await response.json() };
      } catch {
        return failure("invalid response JSON");
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  function recordUsage(completion: ChatCompletion) {
    const usage = completion.usage;
    if (!usage) return;
    const total = count(usage.total_tokens);
    tokens += total;
    console.log(
      `LLM player usage: ${count(usage.prompt_tokens)} prompt + ` +
        `${count(usage.completion_tokens)} completion = ${total} tokens ` +
        `(${tokens} this ${noun})`,
    );
  }

  return {
    usage: () => ({ llmCalls, tokens }),

    async choose(request) {
      const { signal } = request;
      if (signal.aborted) return { failed: "aborted" };
      if (
        llmCalls >= MAX_LLM_CALLS_PER_TASK ||
        processBudget.calls >= MAX_LLM_CALLS_PER_PROCESS
      ) {
        return { failed: "call cap reached" };
      }
      llmCalls++;
      processBudget.calls++;

      const result = await post(
        {
          model: LLM_PLAYER_MODEL,
          reasoning_effort: "none",
          max_completion_tokens: LLM_PLAYER_MAX_COMPLETION_TOKENS,
          response_format: request.responseFormat,
          messages: [
            { role: "system", content: request.systemPrompt },
            { role: "user", content: request.userMessage },
          ],
        },
        signal,
      );
      if ("failed" in result) return result;
      if (typeof result.json !== "object" || result.json === null) {
        return { failed: "invalid response" };
      }
      const completion = result.json as ChatCompletion;
      recordUsage(completion);

      const first = Array.isArray(completion.choices)
        ? completion.choices[0]
        : undefined;
      const message = first?.message;
      if (!message) return { failed: "invalid response" };
      if (typeof message.refusal === "string" && message.refusal !== "") {
        return { failed: "refusal" };
      }
      if (first.finish_reason === "length") {
        return { failed: "incomplete reply" };
      }
      let reply: unknown;
      try {
        reply = JSON.parse(String(message.content));
      } catch {
        return { failed: "invalid reply JSON" };
      }
      const { choice } = (reply ?? {}) as { choice?: unknown };
      if (
        typeof choice !== "number" ||
        !Number.isInteger(choice) ||
        choice < 1 ||
        choice > request.optionCount
      ) {
        return { failed: "invalid choice" };
      }
      return { reply: reply as LlmReply };
    },
  };
}
