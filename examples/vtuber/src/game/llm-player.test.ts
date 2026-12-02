import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HARU_PLAY_STYLE } from "../app/lib/character";
import type { BoardObservation, CellView } from "./minesweeper/board.ts";
import type { Analysis } from "./minesweeper/solver.ts";
import type { PlayStyle } from "./play-style.ts";
import {
  LLM_PLAYER_MAX_COMPLETION_TOKENS,
  LLM_PLAYER_MODEL,
  LLM_PLAYER_RESPONSE_FORMAT,
  LLM_PLAYER_SYSTEM_PROMPT,
  LLM_NEUTRAL_REASON,
  LLM_PLAYER_TIMEOUT_MS,
  LLM_REASON_MAX_CODE_POINTS,
  MAX_LLM_CALLS_PER_BOARD,
  MAX_LLM_CALLS_PER_PROCESS,
  createLlmPlayer,
  type LlmProcessBudget,
} from "./llm-player.ts";
import { createRulePlayer, type Observation } from "./player.ts";

const COLS = 4;
const FAKE_KEY = "sk-test-FAKEKEY0123456789abcdefghij";

const flagsOn: PlayStyle = {
  digest: "Plays fast and loves corners.",
  riskMargin: 0.1,
  hesitationMs: 2500,
  flagMines: true,
  skill: "expert",
  opening: "corner",
};
const flagsOff: PlayStyle = { ...flagsOn, flagMines: false };

const index = (label: string) =>
  (Number(label.slice(1)) - 1) * COLS + label.charCodeAt(0) - 65;

const at = (label: string) => ({
  col: label.charCodeAt(0) - 65,
  row: Number(label.slice(1)) - 1,
});

/**
 * A 4x4 observation in playing state. `risk` lists every hidden unflagged
 * cell by label; every other cell is open with a 1.
 */
function observe(spec: {
  risk: Record<string, number>;
  safe?: string[];
  mines?: string[];
}): Observation<BoardObservation> {
  const hidden = new Set(Object.keys(spec.risk).map(index));
  const cells = Array.from(
    { length: COLS * COLS },
    (_, i): CellView =>
      hidden.has(i) ? { state: "hidden" } : { state: "open", number: 1 },
  );
  const analysis: Analysis = {
    safe: (spec.safe ?? []).map(index).sort((a, b) => a - b),
    mines: (spec.mines ?? []).map(index).sort((a, b) => a - b),
    risk: new Map(Object.entries(spec.risk).map(([l, p]) => [index(l), p])),
    exact: true,
  };
  const view: BoardObservation = {
    cols: COLS,
    rows: COLS,
    mines: 3,
    status: "playing",
    revision: 7,
    cells,
  };
  return { view, analysis, revision: 7 };
}

// Two near-tied guesses, C3 lowest: the rule pick is C3.
const twoGuesses = () => observe({ risk: { C3: 0.2, D4: 0.25 } });

function completion(
  content: string | null,
  overrides: { finish_reason?: string; refusal?: string | null } = {},
  totalTokens = 120,
) {
  return {
    choices: [
      {
        finish_reason: overrides.finish_reason ?? "stop",
        message: {
          role: "assistant",
          content,
          refusal: overrides.refusal ?? null,
        },
      },
    ],
    usage: {
      prompt_tokens: totalTokens - 20,
      completion_tokens: 20,
      total_tokens: totalTokens,
    },
  };
}

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const answer = (choice: number, reason = "feels open", totalTokens = 120) =>
  ok(completion(JSON.stringify({ choice, reason }), {}, totalTokens));

type FakeFetch = ReturnType<typeof vi.fn<typeof fetch>>;

function player(
  fetchImpl: FakeFetch,
  style: PlayStyle = flagsOn,
  processBudget: LlmProcessBudget = { calls: 0 },
) {
  return createLlmPlayer({
    apiKey: FAKE_KEY,
    fetch: fetchImpl,
    rule: createRulePlayer(style),
    style,
    processBudget,
  });
}

const decideOptions = (signal = new AbortController().signal) => ({
  signal,
  deadlineAt: 10_000,
});

function sentBody(fetchImpl: FakeFetch, call = 0) {
  const init = fetchImpl.mock.calls[call][1] as RequestInit;
  return JSON.parse(init.body as string) as {
    model: string;
    reasoning_effort: string;
    max_completion_tokens: number;
    response_format: unknown;
    messages: { role: string; content: string }[];
  };
}

const candidateLabels = (userMessage: string) =>
  userMessage
    .split("\n")
    .map((line) => /^\d\. ([A-Z]\d+):/.exec(line)?.[1])
    .filter(Boolean);

/** A fetch that never answers until its signal aborts. */
const hanging = () =>
  vi.fn<typeof fetch>(
    (_url, init) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      }),
  );

let consoleCalls: () => string;

beforeEach(() => {
  const spies = (["log", "warn", "error", "info", "debug"] as const).map(
    (method) => vi.spyOn(console, method).mockImplementation(() => {}),
  );
  consoleCalls = () =>
    JSON.stringify(spies.flatMap((spy) => spy.mock.calls.map(String)));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the request", () => {
  it("posts one strict, static Chat Completions request", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(2));
    await player(fetchImpl).decide(twoGuesses(), decideOptions());

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(init?.method).toBe("POST");
    const body = sentBody(fetchImpl);
    expect(body.model).toBe(LLM_PLAYER_MODEL);
    expect(body.model).toBe("gpt-5.6-terra");
    expect(body.reasoning_effort).toBe("none");
    expect(body.max_completion_tokens).toBe(LLM_PLAYER_MAX_COMPLETION_TOKENS);
    expect(LLM_PLAYER_MAX_COMPLETION_TOKENS).toBe(150);
    expect(body.response_format).toEqual(LLM_PLAYER_RESPONSE_FORMAT);
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: {
        name: "minesweeper_guess",
        strict: true,
        schema: {
          type: "object",
          properties: {
            choice: { type: "integer", minimum: 1, maximum: 4 },
            reason: { type: "string" },
          },
          required: ["choice", "reason"],
          additionalProperties: false,
        },
      },
    });
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user"]);
  });

  it("puts the digest only in the user message and no persona in the system prompt", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    await player(fetchImpl, HARU_PLAY_STYLE).decide(
      observe({ risk: { C3: 0.2, D4: 0.22 } }),
      decideOptions(),
    );
    const [system, user] = sentBody(fetchImpl).messages;
    expect(system.content).toBe(LLM_PLAYER_SYSTEM_PROMPT);
    expect(system.content).not.toContain("Haru");
    expect(system.content).not.toContain(HARU_PLAY_STYLE.digest);
    expect(user.content).toContain(HARU_PLAY_STYLE.digest);
    expect(user.content).toContain("Board 4x4, 3 mines");
    expect(user.content).toContain("1. C3: 20% mine chance");
    expect(user.content).toContain("2. D4: 22% mine chance");
    expect(user.content).toMatch(/D4: [^\n]*corner/);
    expect(user.content).toMatch(/C3: [^\n]*touches the 1 at B2/);
  });

  it.each([
    [true, "Mine chances are exact."],
    [false, "Mine chances are estimates."],
  ])("says whether the chances are exact (%s)", async (exact, line) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    const obs = twoGuesses();
    obs.analysis.exact = exact;
    await player(fetchImpl).decide(obs, decideOptions());
    const [system, user] = sentBody(fetchImpl).messages;
    expect(user.content.split("\n")).toContain(line);
    // A lower skill may miss a provable cell, so the shared prompt claims
    // neither a proof nor computed chances.
    expect(system.content).not.toMatch(/proven|solver|computed/i);
  });

  it("offers at most four candidates", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    await player(fetchImpl).decide(
      observe({
        risk: { A1: 0.3, B1: 0.3, C1: 0.3, D1: 0.3, A2: 0.3, B2: 0.3 },
      }),
      decideOptions(),
    );
    const user = sentBody(fetchImpl).messages[1].content;
    expect(candidateLabels(user)).toEqual(["A1", "A2", "B1", "B2"]);
  });

  it("sends the same system prompt and schema for different observations", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    const llm = player(fetchImpl);
    await llm.decide(twoGuesses(), decideOptions());
    await llm.decide(
      observe({ risk: { A1: 0.4, B4: 0.42, D2: 0.45 } }),
      decideOptions(),
    );
    const first = sentBody(fetchImpl, 0);
    const second = sentBody(fetchImpl, 1);
    expect(second.messages[1].content).not.toBe(first.messages[1].content);
    expect(second.messages[0]).toEqual(first.messages[0]);
    expect(second.response_format).toEqual(first.response_format);
  });
});

describe("rule-first turns", () => {
  it("takes a certain safe cell with no fetch", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    const obs = observe({ risk: { B2: 0, C3: 0.3, D4: 0.3 }, safe: ["B2"] });
    await expect(
      player(fetchImpl).decide(obs, decideOptions()),
    ).resolves.toEqual(
      await createRulePlayer(flagsOn).decide(obs, decideOptions()),
    );
    await expect(
      player(fetchImpl).decide(obs, decideOptions()),
    ).resolves.toMatchObject({ action: { type: "reveal", ...at("B2") } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("flags a certain mine with flags on, with no fetch", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    const obs = observe({ risk: { A1: 1, C3: 0.3, D4: 0.3 }, mines: ["A1"] });
    await expect(
      player(fetchImpl).decide(obs, decideOptions()),
    ).resolves.toEqual({
      action: { type: "flag", ...at("A1") },
      reason: "proven mine",
      by: "rule",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("takes a single guess candidate with no fetch", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    const obs = observe({ risk: { C3: 0.2, D4: 0.5 } });
    await expect(
      player(fetchImpl).decide(obs, decideOptions()),
    ).resolves.toEqual({
      action: { type: "reveal", ...at("C3") },
      reason: "lowest risk left",
      by: "rule",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("asks once with flags off, a proven mine and two guesses, never offering the mine", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(2));
    const style = { ...flagsOff, riskMargin: 0.15 };
    const obs = observe({ risk: { A1: 1, C2: 0.9, D4: 0.92 }, mines: ["A1"] });
    const decision = await player(fetchImpl, style).decide(
      obs,
      decideOptions(),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(candidateLabels(sentBody(fetchImpl).messages[1].content)).toEqual([
      "C2",
      "D4",
    ]);
    expect(decision).toEqual({
      action: { type: "reveal", ...at("D4") },
      reason: "feels open",
      by: "llm",
    });
  });
});

describe("a valid reply", () => {
  it("reveals the chosen candidate tagged llm", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      answer(2, "  the  corner\n looks open  "),
    );
    await expect(
      player(fetchImpl).decide(twoGuesses(), decideOptions()),
    ).resolves.toEqual({
      action: { type: "reveal", ...at("D4") },
      reason: "the corner looks open",
      by: "llm",
    });
  });

  it("caps the reason by code points, not UTF-16 units", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      answer(1, "\u{1F600}".repeat(70)),
    );
    const { reason } = await player(fetchImpl).decide(
      twoGuesses(),
      decideOptions(),
    );
    expect([...reason]).toHaveLength(LLM_REASON_MAX_CODE_POINTS);
    expect(reason).toBe("\u{1F600}".repeat(LLM_REASON_MAX_CODE_POINTS));
  });

  it.each([
    "D4 looks safer",
    "about 50 percent",
    "AA12 feels open",
    "\uFF14 is lucky",
  ])(
    "keeps the choice but replaces a reason naming a number or cell: %s",
    async (said) => {
      const fetchImpl = vi.fn<typeof fetch>(async () => answer(1, said));
      await expect(
        player(fetchImpl).decide(twoGuesses(), decideOptions()),
      ).resolves.toEqual({
        action: { type: "reveal", ...at("C3") },
        reason: LLM_NEUTRAL_REASON,
        by: "llm",
      });
    },
  );

  // The prompt forbids odds whether or not the chances are exact, so the check
  // does not depend on it.
  describe.each([true, false])("with exact %s chances", (exact) => {
    const decide = (said: string) => {
      const obs = twoGuesses();
      obs.analysis.exact = exact;
      const fetchImpl = vi.fn<typeof fetch>(async () => answer(1, said));
      return player(fetchImpl).decide(obs, decideOptions());
    };

    it.each([
      "basically a coin flip",
      "a coin-toss either way",
      "Coin flips favor edges",
      "a toss-up really",
      "a better CHANCE here",
      "lower chances of a mine",
      "the odds look kinder",
      "under ten percent",
      "a small percentage",
      "ten per cent or so",
      "ten % at most",
      "ten\uFF05 at most",
      "fifty-fifty call",
      "fifty fifty call",
      "one in five feels fine",
      "one-in-five feels fine",
      "one out of five at worst",
      "likely safe",
      "unlikely to blow up",
      "likeliest to be clear",
      "a low likelihood of trouble",
      "low probability of a mine",
      "probably clear",
      "the less probable mine",
      "about half as risky",
      "_likely_ fine",
    ])(
      "keeps the choice but replaces a reason naming odds: %s",
      async (said) => {
        await expect(decide(said)).resolves.toEqual({
          action: { type: "reveal", ...at("C3") },
          reason: LLM_NEUTRAL_REASON,
          by: "llm",
        });
      },
    );

    it.each([
      "feels open",
      "behalf of the corner",
      "a chancellor's hunch",
      "it oddly feels calm",
      "percentile-free hunch",
      "coins and flips aside",
      "a likeable corner",
      "safer by feel",
    ])("keeps a reason that names no odds: %s", async (said) => {
      await expect(decide(said)).resolves.toMatchObject({ reason: said });
    });
  });

  it("does not ask for a reason in words the check rejects", () => {
    const asks =
      LLM_PLAYER_SYSTEM_PROMPT.split("so choose by")[1].split("Reply with")[0];
    expect(asks).toContain("open an area");
    expect(asks).not.toMatch(/likely|chance|odds|probab/i);
  });

  it("strips control and format characters before capping", async () => {
    const c = String.fromCharCode;
    // NUL, BEL, zero-width space, zero-width joiner, RTL override, BOM, and
    // a tab and a newline that become spaces.
    const said =
      c(0x0) +
      "the" +
      c(0x7) +
      c(0x200b) +
      " cor" +
      c(0x200d) +
      "ner" +
      c(0x9) +
      c(0x202e) +
      "looks" +
      c(0xa) +
      c(0xfeff) +
      "open" +
      c(0x7f);
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1, said));
    const { reason, by } = await player(fetchImpl).decide(
      twoGuesses(),
      decideOptions(),
    );
    expect(by).toBe("llm");
    expect(reason).toBe("the corner looks open");
    expect(reason).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  });

  it("caps after stripping, so format characters do not use up the cap", async () => {
    const said = (String.fromCharCode(0x200b) + "a").repeat(70);
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1, said));
    const { reason } = await player(fetchImpl).decide(
      twoGuesses(),
      decideOptions(),
    );
    expect(reason).toBe("a".repeat(LLM_REASON_MAX_CODE_POINTS));
  });
});

describe("fallbacks to the rule pick", () => {
  const rulePick = {
    action: { type: "reveal", ...at("C3") },
    reason: "lowest risk left",
    by: "fallback",
  };

  it("falls back on timeout", async () => {
    vi.useFakeTimers();
    const fetchImpl = hanging();
    let settled = false;
    const pending = player(fetchImpl)
      .decide(twoGuesses(), decideOptions())
      .finally(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(LLM_PLAYER_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual(rulePick);
    expect(LLM_PLAYER_TIMEOUT_MS).toBe(6_000);
    expect(consoleCalls()).toContain("timeout");
  });

  it.each([
    [
      "a network error",
      "network error",
      async (): Promise<Response> => {
        throw new TypeError("fetch failed");
      },
    ],
    [
      "a non-2xx status",
      "HTTP 500",
      async () => new Response("oops", { status: 500 }),
    ],
    [
      "a refusal",
      "refusal",
      async () => ok(completion(null, { refusal: "I can't help with that." })),
    ],
    [
      "a reply cut off at the token limit",
      "incomplete reply",
      async () =>
        ok(completion('{"choice": 1, "rea', { finish_reason: "length" })),
    ],
    [
      "invalid reply JSON",
      "invalid reply JSON",
      async () => ok(completion("not json")),
    ],
    [
      "an invalid response body",
      "invalid response JSON",
      async () => new Response("<html>"),
    ],
    [
      "a choice past the offered candidates",
      "invalid choice",
      async () => answer(3),
    ],
    ["a choice of zero", "invalid choice", async () => answer(0)],
    ["an empty reason", "empty reason", async () => answer(1, "   ")],
  ])("falls back on %s", async (_name, label, impl) => {
    const fetchImpl = vi.fn<typeof fetch>(impl);
    await expect(
      player(fetchImpl).decide(twoGuesses(), decideOptions()),
    ).resolves.toEqual(rulePick);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(consoleCalls()).toContain(`rule pick: ${label}`);
  });

  it("falls back on a refusal or a cut-off reply even when the content parses", async () => {
    const valid = JSON.stringify({ choice: 2, reason: "feels open" });
    for (const overrides of [
      { refusal: "I can't help with that." },
      { finish_reason: "length" },
    ]) {
      const fetchImpl = vi.fn<typeof fetch>(async () =>
        ok(completion(valid, overrides)),
      );
      await expect(
        player(fetchImpl).decide(twoGuesses(), decideOptions()),
      ).resolves.toEqual(rulePick);
    }
  });

  it("logs only the status of a failed response", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response("provider detail", { status: 503 }),
    );
    await player(fetchImpl).decide(twoGuesses(), decideOptions());
    expect(consoleCalls()).toContain("HTTP 503");
    expect(consoleCalls()).not.toContain("provider detail");
  });

  it("stops at the per-board cap without a fetch", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(2));
    const budget = { calls: 0 };
    const llm = player(fetchImpl, flagsOn, budget);
    for (let i = 0; i < MAX_LLM_CALLS_PER_BOARD; i++) {
      expect((await llm.decide(twoGuesses(), decideOptions())).by).toBe("llm");
    }
    await expect(llm.decide(twoGuesses(), decideOptions())).resolves.toEqual(
      rulePick,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(MAX_LLM_CALLS_PER_BOARD);
    expect(llm.usage().llmCalls).toBe(MAX_LLM_CALLS_PER_BOARD);
    expect(MAX_LLM_CALLS_PER_BOARD).toBe(8);

    // A new board's player has its own per-board count.
    const next = player(fetchImpl, flagsOn, budget);
    expect((await next.decide(twoGuesses(), decideOptions())).by).toBe("llm");
    expect(budget.calls).toBe(MAX_LLM_CALLS_PER_BOARD + 1);
  });

  it("stops at the per-process cap without a fetch", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(2));
    const budget = { calls: MAX_LLM_CALLS_PER_PROCESS - 1 };
    expect(
      (
        await player(fetchImpl, flagsOn, budget).decide(
          twoGuesses(),
          decideOptions(),
        )
      ).by,
    ).toBe("llm");
    await expect(
      player(fetchImpl, flagsOn, budget).decide(twoGuesses(), decideOptions()),
    ).resolves.toEqual(rulePick);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(budget.calls).toBe(MAX_LLM_CALLS_PER_PROCESS);
    expect(MAX_LLM_CALLS_PER_PROCESS).toBe(60);
  });
});

describe("caller abort", () => {
  it("aborts the in-flight fetch", async () => {
    const fetchImpl = hanging();
    const controller = new AbortController();
    const pending = player(fetchImpl).decide(
      twoGuesses(),
      decideOptions(controller.signal),
    );
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    const fetchSignal = fetchImpl.mock.calls[0][1]?.signal;
    expect(fetchSignal?.aborted).toBe(false);
    controller.abort();
    expect(fetchSignal?.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({ by: "fallback" });
    expect(consoleCalls()).toContain("aborted");
  });

  it("makes no fetch when already aborted", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    const controller = new AbortController();
    controller.abort();
    const llm = player(fetchImpl);
    await expect(
      llm.decide(twoGuesses(), decideOptions(controller.signal)),
    ).resolves.toMatchObject({ by: "fallback" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(llm.usage().llmCalls).toBe(0);
  });
});

describe("usage", () => {
  it("logs each response's usage as numbers and sums it per board", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(answer(1, "feels open", 30))
      .mockResolvedValueOnce(ok(completion(null, { refusal: "no" }, 45)));
    const llm = player(fetchImpl);
    expect(llm.usage()).toEqual({ llmCalls: 0, tokens: 0 });
    await llm.decide(twoGuesses(), decideOptions());
    await llm.decide(twoGuesses(), decideOptions());
    expect(llm.usage()).toEqual({ llmCalls: 2, tokens: 75 });
    expect(consoleCalls()).toContain("= 30 tokens (30 this board)");
    expect(consoleCalls()).toContain("= 45 tokens (75 this board)");
  });
});

describe("key hygiene", () => {
  it("sends the key only as the bearer token", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    await player(fetchImpl).decide(twoGuesses(), decideOptions());
    const init = fetchImpl.mock.calls[0][1];
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${FAKE_KEY}`,
    );
    expect(init?.body).not.toContain(FAKE_KEY);
  });

  it.each([
    [
      "a rejected fetch",
      async (): Promise<Response> => {
        throw new Error(`Incorrect API key provided: ${FAKE_KEY}`, {
          cause: { key: FAKE_KEY },
        });
      },
    ],
    [
      "a 401",
      async () =>
        new Response(
          JSON.stringify({
            error: { message: `Incorrect API key provided: ${FAKE_KEY}` },
          }),
          { status: 401 },
        ),
    ],
  ])(
    "keeps the key out of the reason and the console on %s",
    async (_n, impl) => {
      const fetchImpl = vi.fn<typeof fetch>(impl);
      const decision = await player(fetchImpl).decide(
        twoGuesses(),
        decideOptions(),
      );
      expect(decision.by).toBe("fallback");
      expect(decision.reason).not.toContain(FAKE_KEY);
      expect(consoleCalls()).not.toContain(FAKE_KEY);
      expect(consoleCalls()).not.toContain("Incorrect API key");
    },
  );
});
