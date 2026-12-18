import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CharivoProviderError,
  LLMMessage,
  ToolDefinition,
} from "@charivo/core";

const openaiMocks = vi.hoisted(() => {
  const instances: { config: unknown }[] = [];

  type ChatPayload = {
    model: string;
    messages: Array<Record<string, unknown>>;
    temperature?: number;
    max_tokens?: number;
    tools?: Array<Record<string, unknown>>;
  };

  type ChatCompletionLike = {
    model?: string;
    usage?: Record<string, unknown>;
    choices: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<Record<string, unknown>>;
      };
    }>;
  };

  const createCompletion = vi.fn(
    async (
      _payload: ChatPayload,
      _options?: { signal?: AbortSignal },
    ): Promise<ChatCompletionLike> => ({
      choices: [
        {
          message: { content: "Final answer" },
        },
      ],
    }),
  );

  class MockOpenAI {
    chat = {
      completions: {
        create: createCompletion,
      },
    };

    constructor(public config: unknown) {
      instances.push(this);
    }
  }

  return { createCompletion, MockOpenAI, instances };
});

vi.mock("openai", () => ({
  default: openaiMocks.MockOpenAI,
}));

import { GeminiLLMProvider } from "../../src/gemini/provider";

beforeEach(() => {
  openaiMocks.createCompletion.mockClear();
  openaiMocks.createCompletion.mockResolvedValue({
    choices: [
      {
        message: { content: "Final answer" },
      },
    ],
  });
  openaiMocks.instances.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("GeminiLLMProvider", () => {
  it("constructs the SDK client with the Gemini OpenAI-compatible baseURL", () => {
    new GeminiLLMProvider({
      apiKey: "gemini-key",
      dangerouslyAllowBrowser: true,
    });

    expect(openaiMocks.instances[0]!.config).toMatchObject({
      apiKey: "gemini-key",
      dangerouslyAllowBrowser: true,
      baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    });
  });

  it("throws CharivoStateError when constructed in a browser without opting in", () => {
    vi.stubGlobal("window", {});

    expect(() => new GeminiLLMProvider({ apiKey: "gemini-key" })).toThrow(
      "Gemini LLM provider is for server-side use only. Set dangerouslyAllowBrowser: true for testing",
    );
  });

  it("uses default model 'gemini-3.5-flash-lite' when not specified", async () => {
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    await provider.generateResponse([{ role: "user", content: "hi" }]);

    expect(openaiMocks.createCompletion.mock.calls[0]![0].model).toBe(
      "gemini-3.5-flash-lite",
    );
  });

  it("omits temperature and reasoning_effort when no temperature is configured", async () => {
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    await provider.generateResponse([{ role: "user", content: "hi" }]);

    const payload = openaiMocks.createCompletion.mock.calls[0]![0];
    expect(payload).not.toHaveProperty("temperature");
    expect(payload).not.toHaveProperty("reasoning_effort");
    expect(payload.max_tokens).toBe(1000);
  });

  it("forwards configured model, temperature (including 0), and maxTokens", async () => {
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      model: "custom-model",
      temperature: 0,
      maxTokens: 500,
      dangerouslyAllowBrowser: true,
    });

    await provider.generateResponse([{ role: "user", content: "hi" }]);

    expect(openaiMocks.createCompletion).toHaveBeenCalledWith(
      {
        model: "custom-model",
        messages: [{ role: "user", content: "hi" }],
        temperature: 0,
        max_tokens: 500,
      },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("passes plain messages through unchanged", async () => {
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    const history: LLMMessage[] = [
      { role: "system", content: "You are Hiyori" },
      { role: "user", content: "hi" },
    ];

    await provider.generateResponse(history);

    const payload = openaiMocks.createCompletion.mock.calls[0]![0];
    expect(payload.messages).toEqual(history);
  });

  it("maps tool turns onto the chat.completions payload", async () => {
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    await provider.generateResponse([
      { role: "user", content: "weather?" },
      {
        role: "assistant",
        content: "checking",
        toolCalls: [
          { id: "call_1", name: "get_weather", arguments: { city: "Seoul" } },
        ],
      },
      { role: "tool", content: '{"temp":21}', toolCallId: "call_1" },
    ]);

    const payload = openaiMocks.createCompletion.mock.calls[0]![0];
    expect(payload.messages).toEqual([
      { role: "user", content: "weather?" },
      {
        role: "assistant",
        content: "checking",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Seoul"}' },
            extra_content: {
              google: { thought_signature: "skip_thought_signature_validator" },
            },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: '{"temp":21}' },
    ]);
    expect(payload).not.toHaveProperty("tools");
  });

  it("wraps request failures as CharivoProviderError", async () => {
    const error = Object.assign(new Error("Rate limit exceeded"), {
      status: 429,
    });
    openaiMocks.createCompletion.mockRejectedValueOnce(error);
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    await expect(
      provider.generateResponse([{ role: "user", content: "hi" }]),
    ).rejects.toMatchObject({
      name: "CharivoProviderError",
      code: "CHARIVO_PROVIDER_ERROR",
      message: "Rate limit exceeded",
      cause: error,
    } satisfies Partial<CharivoProviderError>);
  });

  it("propagates timeout errors without provider wrapping", async () => {
    vi.useFakeTimers();
    openaiMocks.createCompletion.mockImplementationOnce(
      () => new Promise(() => undefined),
    );
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    const request = provider.generateResponse([
      { role: "user", content: "hi" },
    ]);
    const expectation = expect(request).rejects.toMatchObject({
      name: "CharivoTimeoutError",
      code: "CHARIVO_TIMEOUT_ERROR",
      message: "Gemini LLM request timed out after 30000ms",
    });

    const signal = openaiMocks.createCompletion.mock.calls[0]![1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(30_000);

    await expectation;

    expect(signal?.aborted).toBe(true);
  });
});

const weatherTool: ToolDefinition = {
  type: "function",
  name: "get_weather",
  description: "Look up the weather",
  parameters: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
};

const timeTool: ToolDefinition = {
  type: "function",
  name: "get_time",
  description: "Look up the time",
  parameters: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
};

describe("GeminiLLMProvider.generateResponseWithTools", () => {
  it("attaches the thought_signature skip placeholder to only the first tool call of each assistant tool-call turn", async () => {
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    await provider.generateResponseWithTools(
      [
        { role: "system", content: "You are Hiyori" },
        { role: "user", content: "weather and time in Seoul, then Busan?" },
        {
          role: "assistant",
          content: "",
          toolCalls: [
            { id: "call_1", name: "get_weather", arguments: { city: "Seoul" } },
            { id: "call_2", name: "get_time", arguments: { city: "Seoul" } },
          ],
        },
        { role: "tool", content: '{"temp":21}', toolCallId: "call_1" },
        { role: "tool", content: '{"time":"09:00"}', toolCallId: "call_2" },
        { role: "assistant", content: "Got it, anything else?" },
        {
          role: "assistant",
          content: "",
          toolCalls: [
            { id: "call_3", name: "get_weather", arguments: { city: "Busan" } },
          ],
        },
      ],
      [weatherTool, timeTool],
    );

    const payload = openaiMocks.createCompletion.mock.calls[0]![0];
    expect(payload.messages).toEqual([
      { role: "system", content: "You are Hiyori" },
      { role: "user", content: "weather and time in Seoul, then Busan?" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Seoul"}' },
            extra_content: {
              google: { thought_signature: "skip_thought_signature_validator" },
            },
          },
          {
            id: "call_2",
            type: "function",
            function: { name: "get_time", arguments: '{"city":"Seoul"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: '{"temp":21}' },
      { role: "tool", tool_call_id: "call_2", content: '{"time":"09:00"}' },
      { role: "assistant", content: "Got it, anything else?" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_3",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Busan"}' },
            extra_content: {
              google: { thought_signature: "skip_thought_signature_validator" },
            },
          },
        ],
      },
    ]);
  });

  it("maps tool definitions onto the tools payload", async () => {
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    await provider.generateResponseWithTools(
      [{ role: "user", content: "weather?" }],
      [weatherTool],
    );

    const payload = openaiMocks.createCompletion.mock.calls[0]![0];
    expect(payload.tools).toEqual([
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "Look up the weather",
          parameters: weatherTool.parameters,
        },
      },
    ]);
  });

  it("omits the tools param when the round offers no tools", async () => {
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    await provider.generateResponseWithTools(
      [{ role: "user", content: "wrap up" }],
      [],
    );

    const payload = openaiMocks.createCompletion.mock.calls[0]![0];
    expect(payload).not.toHaveProperty("tools");
  });

  it("returns the tool calls requested by the model with decoded arguments", async () => {
    openaiMocks.createCompletion.mockResolvedValueOnce({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "get_weather",
                  arguments: '{"city":"Seoul"}',
                },
              },
            ],
          },
        },
      ],
    });
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    const response = await provider.generateResponseWithTools(
      [{ role: "user", content: "weather?" }],
      [weatherTool],
    );

    expect(response).toEqual({
      content: "",
      toolCalls: [
        { id: "call_1", name: "get_weather", arguments: { city: "Seoul" } },
      ],
    });
  });

  it("wraps request failures as CharivoProviderError", async () => {
    openaiMocks.createCompletion.mockRejectedValueOnce(new Error("timeout"));

    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    await expect(
      provider.generateResponseWithTools(
        [{ role: "user", content: "hi" }],
        [weatherTool],
      ),
    ).rejects.toMatchObject({
      name: "CharivoProviderError",
      code: "CHARIVO_PROVIDER_ERROR",
      message: "timeout",
    });
  });

  it("propagates timeout errors without provider wrapping", async () => {
    vi.useFakeTimers();
    openaiMocks.createCompletion.mockImplementationOnce(
      () => new Promise(() => undefined),
    );
    const provider = new GeminiLLMProvider({
      apiKey: "key",
      dangerouslyAllowBrowser: true,
    });

    const request = provider.generateResponseWithTools(
      [{ role: "user", content: "hi" }],
      [weatherTool],
    );
    const expectation = expect(request).rejects.toMatchObject({
      name: "CharivoTimeoutError",
      code: "CHARIVO_TIMEOUT_ERROR",
      message: "Gemini LLM request timed out after 30000ms",
    });

    const signal = openaiMocks.createCompletion.mock.calls[0]![1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(30_000);

    await expectation;

    expect(signal?.aborted).toBe(true);
  });
});

describe("GeminiLLMProvider usage", () => {
  const usage = {
    // Measured: thinking tokens are counted only in the total.
    prompt_tokens: 23,
    completion_tokens: 2,
    total_tokens: 1199,
  };
  const reported = {
    model: "served-model",
    inputTokens: 23,
    outputTokens: 1176,
  };
  const tools: ToolDefinition[] = [];
  const messages: LLMMessage[] = [{ role: "user", content: "hi" }];

  function setup(
    onUsage: (value: unknown) => void | Promise<void>,
    completion: Record<string, unknown> = {},
  ) {
    openaiMocks.createCompletion.mockResolvedValue({
      model: "served-model",
      usage,
      choices: [{ message: { content: "Final answer" } }],
      ...completion,
    });
    return new GeminiLLMProvider({
      apiKey: "key",
      model: "asked-model",
      dangerouslyAllowBrowser: true,
      onUsage,
    });
  }

  it("reports each request once, with and without tools", async () => {
    const onUsage = vi.fn();
    const provider = setup(onUsage);

    await provider.generateResponse(messages);
    expect(onUsage.mock.calls).toEqual([[reported]]);

    await provider.generateResponseWithTools(messages, tools);
    expect(onUsage.mock.calls).toEqual([[reported], [reported]]);
  });

  it("names the requested model when the API names none", async () => {
    const onUsage = vi.fn();
    await setup(onUsage, { model: undefined }).generateResponse(messages);
    expect(onUsage.mock.calls[0]![0].model).toBe("asked-model");
  });

  it.each([
    ["missing", undefined],
    ["incomplete", { prompt_tokens: 3 }],
  ])("reports nothing when usage is %s", async (_name, value) => {
    const onUsage = vi.fn();
    const reply = await setup(onUsage, { usage: value }).generateResponse(
      messages,
    );
    expect(reply).toBe("Final answer");
    expect(onUsage).not.toHaveBeenCalled();
  });

  it("reports nothing for a failed request", async () => {
    const onUsage = vi.fn();
    const provider = setup(onUsage);
    openaiMocks.createCompletion.mockRejectedValue(new Error("down"));
    await expect(provider.generateResponse(messages)).rejects.toThrow();
    expect(onUsage).not.toHaveBeenCalled();
  });

  it("reports a paid reply whose tool call cannot be read", async () => {
    const onUsage = vi.fn();
    const provider = setup(onUsage, {
      choices: [{ message: { tool_calls: [null] } }],
    });
    await expect(
      provider.generateResponseWithTools(messages, tools),
    ).rejects.toThrow();
    expect(onUsage.mock.calls).toEqual([[reported]]);
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("listener");
      },
    ],
    ["rejects", () => Promise.reject(new Error("listener"))],
  ])("keeps the reply when the listener %s", async (_name, listener) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const reply = await setup(listener).generateResponse(messages);
      expect(reply).toBe("Final answer");
      await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
    } finally {
      log.mockRestore();
    }
  });

  it("does not wait for the listener", async () => {
    const provider = setup(() => new Promise<void>(() => {}));
    expect(await provider.generateResponse(messages)).toBe("Final answer");
    expect(
      (await provider.generateResponseWithTools(messages, tools)).content,
    ).toBe("Final answer");
  });
});

describe("GeminiLLMProvider cancellation", () => {
  it.each(["generateResponse", "generateResponseWithTools"] as const)(
    "%s aborts the request and rejects with the reason when the caller's signal aborts",
    async (method) => {
      openaiMocks.createCompletion.mockImplementationOnce(
        (_payload, options) =>
          new Promise((_, reject) => {
            options?.signal?.addEventListener("abort", () =>
              reject(new Error("Request was aborted.")),
            );
          }),
      );
      const provider = new GeminiLLMProvider({ apiKey: "key" });
      const caller = new AbortController();
      const reason = new Error("interrupted");

      const messages: LLMMessage[] = [{ role: "user", content: "hi" }];
      const request =
        method === "generateResponse"
          ? provider.generateResponse(messages, { signal: caller.signal })
          : provider.generateResponseWithTools(messages, [], {
              signal: caller.signal,
            });
      caller.abort(reason);

      await expect(request).rejects.toBe(reason);
      expect(
        openaiMocks.createCompletion.mock.calls[0]![1]?.signal?.aborted,
      ).toBe(true);
    },
  );
});
