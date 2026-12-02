import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CharivoProviderError,
  ToolDefinition,
  LLMMessage,
} from "@charivo/core";

const openaiMocks = vi.hoisted(() => {
  type ChatPayload = {
    model: string;
    messages: Array<Record<string, unknown>>;
    temperature?: number;
    max_completion_tokens?: number;
    reasoning_effort?: string;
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

    constructor(public config: unknown) {}
  }

  return { createCompletion, MockOpenAI };
});

vi.mock("openai", () => ({
  default: openaiMocks.MockOpenAI,
}));

import { OpenAILLMProvider } from "../../src/openai/provider";

beforeEach(() => {
  openaiMocks.createCompletion.mockClear();
  openaiMocks.createCompletion.mockResolvedValue({
    choices: [
      {
        message: { content: "Final answer" },
      },
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("OpenAILLMProvider", () => {
  it("forwards configuration to the SDK", async () => {
    const provider = new OpenAILLMProvider({
      apiKey: "key",
      model: "custom",
      temperature: 0.5,
      maxTokens: 500,
    });

    await provider.generateResponse([{ role: "user", content: "hi" }]);

    expect(openaiMocks.createCompletion).toHaveBeenCalledWith(
      {
        model: "custom",
        messages: [{ role: "user", content: "hi" }],
        temperature: 0.5,
        max_completion_tokens: 500,
      },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("defaults to gpt-5.6-luna with reasoning off, so tools and temperature are accepted", async () => {
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    await provider.generateResponse([{ role: "user", content: "hi" }]);

    expect(openaiMocks.createCompletion.mock.calls[0]![0]).toMatchObject({
      model: "gpt-5.6-luna",
      temperature: 0.7,
      max_completion_tokens: 1000,
      reasoning_effort: "none",
    });
  });

  it("sends reasoning_effort for a custom model only when it is set", async () => {
    await new OpenAILLMProvider({
      apiKey: "key",
      model: "gpt-4.1-mini",
    }).generateResponse([{ role: "user", content: "hi" }]);
    await new OpenAILLMProvider({
      apiKey: "key",
      model: "gpt-5.6-luna",
    }).generateResponse([{ role: "user", content: "hi" }]);
    await new OpenAILLMProvider({
      apiKey: "key",
      model: "gpt-5.4-mini",
      reasoningEffort: "low",
    }).generateResponse([{ role: "user", content: "hi" }]);

    const [plain, namedDefault, reasoning] =
      openaiMocks.createCompletion.mock.calls.map((call) => call[0]);
    expect(plain).not.toHaveProperty("reasoning_effort");
    expect(namedDefault).toMatchObject({ reasoning_effort: "none" });
    expect(reasoning).toMatchObject({ reasoning_effort: "low" });
  });

  it("maps tool turns onto the chat.completions payload", async () => {
    const provider = new OpenAILLMProvider({ apiKey: "key" });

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
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: '{"temp":21}' },
    ]);
    expect(payload).not.toHaveProperty("tools");
  });

  it("wraps rate-limit errors as provider errors", async () => {
    const error = Object.assign(new Error("Rate limit exceeded"), {
      status: 429,
    });
    openaiMocks.createCompletion.mockRejectedValueOnce(error);
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    await expect(
      provider.generateResponse([{ role: "user", content: "hi" }]),
    ).rejects.toMatchObject({
      name: "CharivoProviderError",
      code: "CHARIVO_PROVIDER_ERROR",
      message: "Rate limit exceeded",
      cause: error,
    } satisfies Partial<CharivoProviderError>);
  });

  it("wraps invalid-key errors as provider errors", async () => {
    const error = Object.assign(new Error("Invalid API key"), {
      status: 401,
    });
    openaiMocks.createCompletion.mockRejectedValueOnce(error);
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    await expect(
      provider.generateResponse([{ role: "user", content: "hi" }]),
    ).rejects.toMatchObject({
      name: "CharivoProviderError",
      code: "CHARIVO_PROVIDER_ERROR",
      message: "Invalid API key",
      cause: error,
    } satisfies Partial<CharivoProviderError>);
  });

  it("wraps server errors as provider errors", async () => {
    const error = Object.assign(new Error("OpenAI server error"), {
      status: 500,
    });
    openaiMocks.createCompletion.mockRejectedValueOnce(error);
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    await expect(
      provider.generateResponse([{ role: "user", content: "hi" }]),
    ).rejects.toMatchObject({
      name: "CharivoProviderError",
      code: "CHARIVO_PROVIDER_ERROR",
      message: "OpenAI server error",
      cause: error,
    } satisfies Partial<CharivoProviderError>);
  });

  it("wraps network errors without status as provider errors", async () => {
    const error = new TypeError("fetch failed");
    openaiMocks.createCompletion.mockRejectedValueOnce(error);
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    await expect(
      provider.generateResponse([{ role: "user", content: "hi" }]),
    ).rejects.toMatchObject({
      name: "CharivoProviderError",
      code: "CHARIVO_PROVIDER_ERROR",
      message: "fetch failed",
      cause: error,
    } satisfies Partial<CharivoProviderError>);
  });

  it("propagates timeout errors without provider wrapping", async () => {
    vi.useFakeTimers();
    openaiMocks.createCompletion.mockImplementationOnce(
      () => new Promise(() => undefined),
    );
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    const request = provider.generateResponse([
      { role: "user", content: "hi" },
    ]);
    const expectation = expect(request).rejects.toMatchObject({
      name: "CharivoTimeoutError",
      code: "CHARIVO_TIMEOUT_ERROR",
      message: "OpenAI LLM request timed out after 30000ms",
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

function respondWithToolCall(toolCall: Record<string, unknown>): void {
  openaiMocks.createCompletion.mockResolvedValueOnce({
    choices: [{ message: { content: null, tool_calls: [toolCall] } }],
  });
}

describe("OpenAILLMProvider.generateResponseWithTools", () => {
  it("sends the default model's tool requests with reasoning off", async () => {
    // gpt-5.6-luna rejects function tools unless reasoning_effort is "none".
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    await provider.generateResponseWithTools(
      [{ role: "user", content: "weather?" }],
      [weatherTool],
    );

    expect(openaiMocks.createCompletion.mock.calls[0]![0]).toMatchObject({
      model: "gpt-5.6-luna",
      reasoning_effort: "none",
      max_completion_tokens: 1000,
      tools: [expect.objectContaining({ type: "function" })],
    });
  });

  it("maps tool turns and definitions onto the chat.completions payload", async () => {
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    await provider.generateResponseWithTools(
      [
        { role: "system", content: "You are Hiyori" },
        { role: "user", content: "weather?" },
        {
          role: "assistant",
          content: "checking",
          toolCalls: [
            { id: "call_1", name: "get_weather", arguments: { city: "Seoul" } },
          ],
        },
        { role: "tool", content: '{"temp":21}', toolCallId: "call_1" },
      ],
      [weatherTool],
    );

    const payload = openaiMocks.createCompletion.mock.calls[0]![0];
    expect(payload.messages).toEqual([
      { role: "system", content: "You are Hiyori" },
      { role: "user", content: "weather?" },
      {
        role: "assistant",
        content: "checking",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Seoul"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: '{"temp":21}' },
    ]);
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
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    await provider.generateResponseWithTools(
      [{ role: "user", content: "wrap up" }],
      [],
    );

    const payload = openaiMocks.createCompletion.mock.calls[0]![0];
    expect(payload).not.toHaveProperty("tools");
  });

  it("returns the tool calls requested by the model with decoded arguments", async () => {
    respondWithToolCall({
      id: "call_1",
      type: "function",
      function: {
        name: "get_weather",
        arguments: '{"city":"Seoul","days":2}',
      },
    });
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    const response = await provider.generateResponseWithTools(
      [{ role: "user", content: "weather?" }],
      [weatherTool],
    );

    expect(response).toEqual({
      content: "",
      toolCalls: [
        {
          id: "call_1",
          name: "get_weather",
          arguments: { city: "Seoul", days: 2 },
        },
      ],
    });
  });

  it("omits toolCalls when the model answers with text", async () => {
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    const response = await provider.generateResponseWithTools(
      [{ role: "user", content: "hi" }],
      [weatherTool],
    );

    expect(response.content).toBe("Final answer");
    expect(response).not.toHaveProperty("toolCalls");
  });

  it.each([
    [
      "an empty id",
      {
        id: "",
        type: "function",
        function: { name: "get_weather", arguments: "{}" },
      },
      '"id"',
    ],
    [
      "a missing function name",
      { id: "call_1", type: "function", function: { arguments: "{}" } },
      '"function.name"',
    ],
    [
      "null arguments",
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: "null" },
      },
      '"function.arguments"',
    ],
    [
      "array arguments",
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: "[1]" },
      },
      '"function.arguments"',
    ],
    [
      "unparsable arguments",
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: "{oops" },
      },
      '"function.arguments"',
    ],
    [
      // The SDK models a tool call as function-or-custom and only the function
      // arm maps onto the neutral contract. `type` is the union's
      // discriminator, so a custom call is rejected for its type rather than
      // for the `function` member it never carries.
      "a custom tool call rather than a function call",
      {
        id: "call_1",
        type: "custom",
        custom: { name: "get_weather", input: "{}" },
      },
      'unsupported type "custom"',
    ],
    [
      // Reaching the type check first also means a payload that claims to be
      // custom while carrying a `function` is refused rather than quietly
      // read as a function call.
      "a custom type carrying a function payload anyway",
      {
        id: "call_1",
        type: "custom",
        function: { name: "get_weather", arguments: "{}" },
      },
      'unsupported type "custom"',
    ],
  ])("rejects a tool call with %s", async (_label, toolCall, field) => {
    respondWithToolCall(toolCall);
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    await expect(
      provider.generateResponseWithTools(
        [{ role: "user", content: "weather?" }],
        [weatherTool],
      ),
    ).rejects.toMatchObject({
      name: "CharivoProviderError",
      code: "CHARIVO_PROVIDER_ERROR",
      message: expect.stringContaining(field),
    });
  });

  // A gateway that omits `type` is not rejected for it: the union's
  // discriminator refuses only a type that names something other than a
  // function, so this payload still resolves through the `function` checks.
  it("accepts a tool call that omits its type", async () => {
    respondWithToolCall({
      id: "call_1",
      function: { name: "get_weather", arguments: '{"city":"Seoul"}' },
    });
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    const response = await provider.generateResponseWithTools(
      [{ role: "user", content: "weather?" }],
      [weatherTool],
    );

    expect(response.toolCalls).toEqual([
      { id: "call_1", name: "get_weather", arguments: { city: "Seoul" } },
    ]);
  });

  // `arguments` is typed as unknown off the union, so a non-string reaches the
  // parser. It must be reported as unparsable rather than coerced by
  // `JSON.parse`, which would turn `42` into the number 42 and report the
  // wrong reason.
  it("rejects a tool call whose arguments are not a string", async () => {
    respondWithToolCall({
      id: "call_1",
      type: "function",
      function: { name: "get_weather", arguments: 42 },
    });
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    await expect(
      provider.generateResponseWithTools(
        [{ role: "user", content: "weather?" }],
        [weatherTool],
      ),
    ).rejects.toMatchObject({
      name: "CharivoProviderError",
      message: expect.stringContaining('unparsable "function.arguments"'),
    });
  });

  it("wraps request failures as provider errors", async () => {
    const error = Object.assign(new Error("Rate limit exceeded"), {
      status: 429,
    });
    openaiMocks.createCompletion.mockRejectedValueOnce(error);
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    await expect(
      provider.generateResponseWithTools(
        [{ role: "user", content: "hi" }],
        [weatherTool],
      ),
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
    const provider = new OpenAILLMProvider({ apiKey: "key" });

    const request = provider.generateResponseWithTools(
      [{ role: "user", content: "hi" }],
      [weatherTool],
    );
    const expectation = expect(request).rejects.toMatchObject({
      name: "CharivoTimeoutError",
      code: "CHARIVO_TIMEOUT_ERROR",
      message: "OpenAI LLM request timed out after 30000ms",
    });

    const signal = openaiMocks.createCompletion.mock.calls[0]![1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(30_000);

    await expectation;

    expect(signal?.aborted).toBe(true);
  });
});

describe("OpenAILLMProvider usage", () => {
  const usage = {
    // Measured, except the cached count: reasoning tokens are already inside
    // the completion count.
    prompt_tokens: 24,
    completion_tokens: 60,
    total_tokens: 84,
    completion_tokens_details: { reasoning_tokens: 50 },
    prompt_tokens_details: { cached_tokens: 16 },
  };
  const reported = {
    model: "served-model",
    inputTokens: 24,
    outputTokens: 60,
    cachedInputTokens: 16,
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
    return new OpenAILLMProvider({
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
