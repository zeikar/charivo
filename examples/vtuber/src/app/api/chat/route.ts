import { NextRequest, NextResponse } from "next/server";
import type { LLMUsage } from "@charivo/core";
import { createGeminiLLMProvider } from "@charivo/server/gemini";
import { createOpenAILLMProvider } from "@charivo/server/openai";
import { parseChatRequest } from "../chat-request";
import {
  CHAT_GEMINI_MODEL,
  CHAT_OPENAI_MODEL,
  TOOL_CALLS_PER_ROUND,
} from "../demo-limits";
import { boundReply } from "../reply-budget";

// The route is unauthenticated and the app is loopback-only, so a page on
// another origin must not be able to drive it from the user's browser. A
// non-browser caller sends no Origin, and a JSON content type cannot be sent
// cross-origin without a preflight, which this route never answers.
const ALLOWED_ORIGINS = new Set([
  "http://127.0.0.1:3002",
  "http://localhost:3002",
]);

function getKey(name: "GEMINI_API_KEY" | "OPENAI_API_KEY"): string {
  const apiKey = process.env[name];
  if (!apiKey) {
    throw new Error(`${name} not configured`);
  }
  return apiKey;
}

function createProvider() {
  const provider = process.env.VTUBER_LLM_PROVIDER;
  if (provider === undefined || provider === "" || provider === "gemini") {
    return createGeminiLLMProvider({
      apiKey: getKey("GEMINI_API_KEY"),
      model: CHAT_GEMINI_MODEL,
      onUsage: logUsage,
    });
  }
  if (provider === "openai") {
    // The SDK reads OPENAI_LOG when its client is built, and at `debug` it
    // prints provider error bodies itself; the provider config has no log option.
    process.env.OPENAI_LOG = "off";
    return createOpenAILLMProvider({
      apiKey: getKey("OPENAI_API_KEY"),
      model: CHAT_OPENAI_MODEL,
      // The model rejects `temperature` unless reasoning is off.
      reasoningEffort: "none",
      onUsage: logUsage,
    });
  }
  throw new Error("Unknown VTUBER_LLM_PROVIDER");
}

// Since this module was loaded, so a dev-server reload of it starts over.
let totalTokens = 0;

/** The talker and the avatar classifier both come through here. */
function logUsage(usage: LLMUsage): void {
  const { model, inputTokens, outputTokens, cachedInputTokens } = usage;
  const tokens = inputTokens + outputTokens;
  totalTokens += tokens;
  const cached =
    cachedInputTokens === undefined ? "" : ` (${cachedInputTokens} cached)`;
  console.log(
    `LLM usage: ${model} ${inputTokens} in${cached} + ${outputTokens} out = ${tokens} tokens (${totalTokens} in total)`,
  );
}

/** The upstream HTTP status, if the error's cause carries one. */
function upstreamStatus(error: unknown): number | undefined {
  const cause = (error as { cause?: unknown } | null)?.cause;
  const status = (cause as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin !== null && !ALLOWED_ORIGINS.has(origin)) {
    return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(;|$)/i.test(contentType)) {
    return NextResponse.json(
      { error: "Content-Type must be application/json" },
      { status: 415 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = parseChatRequest(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const llmProvider = createProvider();

    const { messages, tools } = parsed.value;
    const result = await llmProvider.generateResponseWithTools(messages, tools);

    return NextResponse.json({
      success: true,
      message: boundReply(result.content),
      // The request budgets assume at most TOOL_CALLS_PER_ROUND calls per
      // round; more would push the next request past the message cap, so
      // the extra calls are dropped.
      toolCalls: result.toolCalls?.slice(0, TOOL_CALLS_PER_ROUND),
    });
  } catch (error) {
    // The error, its message and its cause carry the provider's text, which
    // can echo a key, so only a fixed message and the numeric status are logged.
    const status = upstreamStatus(error);
    console.error(
      status === undefined
        ? "LLM provider error"
        : `LLM provider error (upstream status ${status})`,
    );

    return NextResponse.json(
      { error: "Failed to generate response" },
      { status: 500 },
    );
  }
}
