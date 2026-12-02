import type { LLMUsage } from "@charivo/core";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_REPLY_MAX_CHARS, TOOL_CALLS_PER_ROUND } from "../demo-limits";

const generateResponseWithTools = vi.fn();
const geminiConfigs: Record<string, unknown>[] = [];
vi.mock("@charivo/server/gemini", () => ({
  createGeminiLLMProvider: (config: Record<string, unknown>) => {
    geminiConfigs.push(config);
    return { generateResponseWithTools };
  },
}));

const openaiGenerate = vi.fn();
const openaiConfigs: Record<string, unknown>[] = [];
let openaiLogAtCreate: string | undefined;
vi.mock("@charivo/server/openai", () => ({
  createOpenAILLMProvider: (config: Record<string, unknown>) => {
    openaiConfigs.push(config);
    openaiLogAtCreate = process.env.OPENAI_LOG;
    return { generateResponseWithTools: openaiGenerate };
  },
}));

import { POST } from "./route";

function post(
  headers: Record<string, string>,
  body: unknown = { messages: [{ role: "user", content: "hi" }] },
) {
  return POST(
    new NextRequest("http://127.0.0.1:3002/api/chat", {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

const JSON_HEADERS = { "content-type": "application/json" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  openaiConfigs.length = 0;
  geminiConfigs.length = 0;
  openaiLogAtCreate = undefined;
  vi.stubEnv("GEMINI_API_KEY", "test-key");
  vi.stubEnv("VTUBER_LLM_PROVIDER", "");
  generateResponseWithTools.mockResolvedValue({ content: "Hello!" });
  openaiGenerate.mockResolvedValue({ content: "From OpenAI" });
});

describe("POST /api/chat: caller checks", () => {
  it.each(["text/plain", "application/x-www-form-urlencoded", ""])(
    "rejects content type %j with 415 before reading the body",
    async (contentType) => {
      const response = await post(
        contentType ? { "content-type": contentType } : {},
      );
      expect(response.status).toBe(415);
      expect(generateResponseWithTools).not.toHaveBeenCalled();
    },
  );

  it.each(["https://evil.example", "http://127.0.0.1:3000", "null"])(
    "rejects origin %s with 403",
    async (origin) => {
      const response = await post({ ...JSON_HEADERS, origin });
      expect(response.status).toBe(403);
      expect(generateResponseWithTools).not.toHaveBeenCalled();
    },
  );

  it.each<Record<string, string>>([
    {},
    { origin: "http://127.0.0.1:3002" },
    { origin: "http://localhost:3002" },
  ])("accepts JSON from %j", async (extra) => {
    const response = await post({
      "content-type": "application/json; charset=utf-8",
      ...extra,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ message: "Hello!" });
  });
});

describe("POST /api/chat: reply bound", () => {
  it("truncates an over-budget reply", async () => {
    const long = "Word. ".repeat(CHAT_REPLY_MAX_CHARS);
    generateResponseWithTools.mockResolvedValue({ content: long });

    const { message } = await (await post(JSON_HEADERS)).json();

    expect(message.length).toBeLessThanOrEqual(CHAT_REPLY_MAX_CHARS);
    expect(message.endsWith("Word.")).toBe(true);
  });
});

describe("POST /api/chat: tool calls", () => {
  it("passes an omitted tools key to the provider as an empty list", async () => {
    await post(JSON_HEADERS);
    expect(generateResponseWithTools).toHaveBeenCalledWith(
      [{ role: "user", content: "hi" }],
      [],
    );
  });

  it("keeps only the first TOOL_CALLS_PER_ROUND calls of a round", async () => {
    const calls = Array.from({ length: 6 }, (_, i) => ({
      id: `c${i}`,
      name: "setExpression",
      arguments: {},
    }));
    generateResponseWithTools.mockResolvedValue({
      content: "",
      toolCalls: calls,
    });
    const body = await (
      await post(JSON_HEADERS, {
        messages: [{ role: "user", content: "hi" }],
        tools: [],
      })
    ).json();
    expect(body.toolCalls).toEqual(calls.slice(0, TOOL_CALLS_PER_ROUND));
  });
});

describe("POST /api/chat: provider switch", () => {
  it.each(["", "gemini"])(
    "uses Gemini only when VTUBER_LLM_PROVIDER is %j",
    async (value) => {
      vi.stubEnv("VTUBER_LLM_PROVIDER", value);
      const response = await post(JSON_HEADERS);
      expect(response.status).toBe(200);
      expect(generateResponseWithTools).toHaveBeenCalledTimes(1);
      expect(openaiConfigs).toEqual([]);
      expect(openaiGenerate).not.toHaveBeenCalled();
    },
  );

  it("uses Gemini when VTUBER_LLM_PROVIDER is unset", async () => {
    delete process.env.VTUBER_LLM_PROVIDER;
    const response = await post(JSON_HEADERS);
    expect(response.status).toBe(200);
    expect(generateResponseWithTools).toHaveBeenCalledTimes(1);
    expect(openaiGenerate).not.toHaveBeenCalled();
  });

  it("builds the OpenAI provider with the pinned model and reasoning off", async () => {
    vi.stubEnv("VTUBER_LLM_PROVIDER", "openai");
    vi.stubEnv("OPENAI_API_KEY", "openai-test-key");
    const response = await post(JSON_HEADERS);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ message: "From OpenAI" });
    expect(openaiConfigs).toEqual([
      {
        apiKey: "openai-test-key",
        model: "gpt-5.6-terra",
        reasoningEffort: "none",
        onUsage: expect.any(Function),
      },
    ]);
    expect(generateResponseWithTools).not.toHaveBeenCalled();
  });

  it("answers 500 without a provider call when the OpenAI key is missing", async () => {
    vi.stubEnv("VTUBER_LLM_PROVIDER", "openai");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await post(JSON_HEADERS);
    expect(response.status).toBe(500);
    expect(openaiConfigs).toEqual([]);
    expect(openaiGenerate).not.toHaveBeenCalled();
    expect(generateResponseWithTools).not.toHaveBeenCalled();
  });

  it("answers 500 without a provider call for an unknown provider", async () => {
    vi.stubEnv("VTUBER_LLM_PROVIDER", "claude");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await post(JSON_HEADERS);
    expect(response.status).toBe(500);
    expect(openaiConfigs).toEqual([]);
    expect(openaiGenerate).not.toHaveBeenCalled();
    expect(generateResponseWithTools).not.toHaveBeenCalled();
  });

  it("bounds the reply and trims tool calls on the OpenAI path", async () => {
    vi.stubEnv("VTUBER_LLM_PROVIDER", "openai");
    vi.stubEnv("OPENAI_API_KEY", "openai-test-key");
    const calls = Array.from({ length: 6 }, (_, i) => ({
      id: `c${i}`,
      name: "setExpression",
      arguments: {},
    }));
    openaiGenerate.mockResolvedValue({
      content: "Word. ".repeat(CHAT_REPLY_MAX_CHARS),
      toolCalls: calls,
    });
    const body = await (await post(JSON_HEADERS)).json();
    expect(body.message.length).toBeLessThanOrEqual(CHAT_REPLY_MAX_CHARS);
    expect(body.toolCalls).toEqual(calls.slice(0, TOOL_CALLS_PER_ROUND));
  });

  it("never leaks a provider error's text, only its numeric status", async () => {
    const fakeKey = "sk-fake-secret-key-123";
    vi.stubEnv("VTUBER_LLM_PROVIDER", "openai");
    vi.stubEnv("OPENAI_API_KEY", fakeKey);
    const cause = Object.assign(new Error(`Incorrect API key ${fakeKey}`), {
      status: 401,
    });
    openaiGenerate.mockRejectedValue(
      new Error(`Provider failed: ${fakeKey}`, { cause }),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnLog = vi.spyOn(console, "warn").mockImplementation(() => {});
    const infoLog = vi.spyOn(console, "log").mockImplementation(() => {});

    const response = await post(JSON_HEADERS);
    const text = await response.text();

    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: "Failed to generate response" });
    expect(text).not.toContain(fakeKey);
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(String(errorLog.mock.calls[0][0])).toContain("401");
    for (const spy of [errorLog, warnLog, infoLog]) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(fakeKey);
      for (const call of spy.mock.calls) {
        for (const arg of call) expect(typeof arg).toBe("string");
      }
    }
  });

  it("forces OPENAI_LOG off before the OpenAI provider is built, and leaves it for Gemini", async () => {
    vi.stubEnv("OPENAI_LOG", "debug");
    vi.stubEnv("VTUBER_LLM_PROVIDER", "openai");
    vi.stubEnv("OPENAI_API_KEY", "openai-test-key");
    await post(JSON_HEADERS);
    expect(openaiLogAtCreate).toBe("off");

    vi.stubEnv("OPENAI_LOG", "debug");
    vi.stubEnv("VTUBER_LLM_PROVIDER", "gemini");
    await post(JSON_HEADERS);
    expect(process.env.OPENAI_LOG).toBe("debug");
  });
});

describe("POST /api/chat: usage log", () => {
  it.each([
    ["gemini", geminiConfigs],
    ["openai", openaiConfigs],
  ])("logs each %s request and the running total", async (name, configs) => {
    vi.stubEnv("VTUBER_LLM_PROVIDER", name);
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await post(JSON_HEADERS);
      const onUsage = configs[0]!.onUsage as (usage: LLMUsage) => void;
      onUsage({ model: "m", inputTokens: 100, outputTokens: 20 });
      onUsage({
        model: "m",
        inputTokens: 50,
        outputTokens: 5,
        cachedInputTokens: 40,
      });

      const lines = log.mock.calls.map(([line]) => String(line));
      expect(lines[0]).toContain("m 100 in + 20 out = 120 tokens");
      expect(lines[1]).toContain("m 50 in (40 cached) + 5 out = 55 tokens");
      const totals = lines.map((line) =>
        Number(/\((\d+) in total\)/.exec(line)![1]),
      );
      expect(totals[1]! - totals[0]!).toBe(55);
    } finally {
      log.mockRestore();
    }
  });
});
