import OpenAI from "openai";
import {
  CharivoStateError,
  LLMProvider,
  toCharivoError,
  type LLMCallOptions,
  type LLMMessage,
  type LLMToolResponse,
  type LLMUsage,
  type ToolDefinition,
} from "@charivo/core";
import {
  toLLMToolResponse,
  toOpenAIChatMessages,
  toOpenAITools,
} from "../openai-tool-format";
import { checkTimeoutMs, withRequestTimeout } from "../request-timeout";
import { reportUsage } from "../usage";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MODEL = "gpt-5.6-luna";

export type OpenAIReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high";

export interface OpenAILLMConfig {
  /** Any non-empty string for a local server that checks no key. */
  apiKey: string;
  /**
   * An OpenAI-compatible endpoint other than OpenAI's, such as a local model
   * server (Ollama, LM Studio, mlx-lm, llama.cpp), e.g.
   * `"http://127.0.0.1:11434/v1"`. Defaults to OpenAI.
   */
  baseURL?: string;
  /**
   * How long one request may take, in ms, before it is aborted with
   * `CharivoTimeoutError`. Defaults to 30 s; a local model can need longer.
   */
  timeoutMs?: number;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /**
   * Sent as `reasoning_effort`. On gpt-5 family models, chat completions
   * accept function tools and a custom `temperature` only with `"none"`.
   * Models without reasoning (gpt-4.1, gpt-4o) reject the parameter, so it is
   * sent only when set - except on the default model, `gpt-5.6-luna`, where
   * it defaults to `"none"`. Set it yourself for other gpt-5 family models.
   */
  reasoningEffort?: OpenAIReasoningEffort;
  /**
   * Called once for each request the API answered with usage, even when the
   * reply itself then cannot be read. It is not awaited, and an error it throws
   * or rejects with is logged without failing the request. A request that
   * times out or gets no answer reports nothing, even if the API bills it.
   */
  onUsage?: (usage: LLMUsage) => void | Promise<void>;
  dangerouslyAllowBrowser?: boolean;
}

export class OpenAILLMProvider implements LLMProvider {
  private openai: OpenAI;
  private model: string;
  private temperature: number;
  private maxTokens: number;
  private timeoutMs: number;
  private onUsage?: (usage: LLMUsage) => void | Promise<void>;
  private reasoningEffort?: OpenAIReasoningEffort;

  constructor(config: OpenAILLMConfig) {
    if (typeof window !== "undefined" && !config.dangerouslyAllowBrowser) {
      throw new CharivoStateError(
        "OpenAI LLM provider is for server-side use only. Set dangerouslyAllowBrowser: true for testing",
      );
    }

    this.timeoutMs = checkTimeoutMs(
      config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      "OpenAI LLM provider",
    );
    this.openai = new OpenAI({
      apiKey: config.apiKey,
      ...(config.baseURL ? { baseURL: config.baseURL } : {}),
      dangerouslyAllowBrowser: config.dangerouslyAllowBrowser,
      // The SDK's own per-attempt timeout (10 min by default) would otherwise
      // cut a longer timeoutMs short.
      timeout: this.timeoutMs,
    });

    this.model = config.model || DEFAULT_MODEL;
    this.temperature = config.temperature ?? 0.7;
    this.maxTokens = config.maxTokens || 1000;
    this.onUsage = config.onUsage;
    this.reasoningEffort =
      config.reasoningEffort ??
      (this.model === DEFAULT_MODEL ? "none" : undefined);
  }

  /** Sampling parameters shared by both request kinds. */
  private requestParams() {
    return {
      model: this.model,
      temperature: this.temperature,
      // gpt-5 family models reject `max_tokens`; every current chat model
      // accepts `max_completion_tokens`.
      max_completion_tokens: this.maxTokens,
      ...(this.reasoningEffort
        ? { reasoning_effort: this.reasoningEffort }
        : {}),
    };
  }

  private timeout(options?: LLMCallOptions) {
    return {
      timeoutMs: this.timeoutMs,
      timeoutMessage: `OpenAI LLM request timed out after ${this.timeoutMs}ms`,
      signal: options?.signal,
    };
  }

  async generateResponse(
    messages: LLMMessage[],
    options?: LLMCallOptions,
  ): Promise<string> {
    try {
      const completion = await withRequestTimeout(
        (signal) =>
          this.openai.chat.completions.create(
            {
              ...this.requestParams(),
              messages: toOpenAIChatMessages(messages),
            },
            { signal },
          ),
        this.timeout(options),
      );

      reportUsage(this.onUsage, this.model, completion);
      return completion.choices[0]?.message?.content || "";
    } catch (error) {
      if (options?.signal?.aborted) throw options.signal.reason;
      throw toCharivoError("provider", error, "OpenAI LLM request failed");
    }
  }

  async generateResponseWithTools(
    messages: LLMMessage[],
    tools: ToolDefinition[],
    options?: LLMCallOptions,
  ): Promise<LLMToolResponse> {
    try {
      const openAITools = toOpenAITools(tools);

      const completion = await withRequestTimeout(
        (signal) =>
          this.openai.chat.completions.create(
            {
              ...this.requestParams(),
              messages: toOpenAIChatMessages(messages),
              ...(openAITools ? { tools: openAITools } : {}),
            },
            { signal },
          ),
        this.timeout(options),
      );

      reportUsage(this.onUsage, this.model, completion);
      return toLLMToolResponse(completion.choices[0]?.message);
    } catch (error) {
      if (options?.signal?.aborted) throw options.signal.reason;
      throw toCharivoError("provider", error, "OpenAI LLM request failed");
    }
  }
}

export function createOpenAILLMProvider(
  config: OpenAILLMConfig,
): OpenAILLMProvider {
  return new OpenAILLMProvider(config);
}
