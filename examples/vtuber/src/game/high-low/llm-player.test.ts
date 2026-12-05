import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HARU_HIGH_LOW_STYLE } from "../../app/lib/character";
import {
  LLM_PLAYER_MAX_COMPLETION_TOKENS,
  LLM_PLAYER_MODEL,
  LLM_PLAYER_TIMEOUT_MS,
  MAX_LLM_CALLS_PER_PROCESS,
  MAX_LLM_CALLS_PER_TASK,
  type LlmProcessBudget,
} from "../llm-choice.ts";
import type { HighLowView } from "./deck.ts";
import {
  HIGH_LOW_LLM_RESPONSE_FORMAT,
  HIGH_LOW_LLM_SYSTEM_PROMPT,
  createHighLowLlmPlayer,
} from "./llm-player.ts";
import { createHighLowRulePlayer, decisive, TURN_REASON } from "./player.ts";
import type { HighLowStyle } from "./style.ts";

const FAKE_KEY = "sk-test-FAKEKEY0123456789abcdefghij";

const style: HighLowStyle = {
  digest: "Plays by feel and banks big pots.",
  hesitationMs: 2500,
  closeMargin: 0.1,
  bigPot: 300,
  talkEvery: 3,
};

/** A playing turn on the eight of spades. */
function turn(patch: Partial<HighLowView> = {}): HighLowView {
  return {
    run: 3,
    left: 27,
    calls: 27,
    card: "8S",
    higher: 12,
    lower: 13,
    ifHigher: 208,
    ifLower: 192,
    rungs: [],
    trail: [],
    banked: 1450,
    status: "playing",
    revision: 9,
    ...patch,
  };
}

// 12 against 13 with no right call yet: a close call, which the rule calls lower.
const closeTurn = () => turn();
// A 320-point run on 10 against 14: a big pot, which the rule cashes out.
const potTurn = () =>
  turn({
    higher: 10,
    lower: 14,
    ifHigher: 768,
    ifLower: 549,
    rungs: [150, 320],
    trail: ["4H", "9D"],
  });
// 20 against 4 with no right call: routine.
const routineTurn = () => turn({ higher: 20, lower: 4, left: 26 });

function completion(
  content: string | null,
  overrides: { finish_reason?: string; refusal?: string | null } = {},
  totalTokens = 90,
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
      prompt_tokens: totalTokens - 10,
      completion_tokens: 10,
      total_tokens: totalTokens,
    },
  };
}

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const reply = (body: unknown, totalTokens = 90) =>
  ok(completion(JSON.stringify(body), {}, totalTokens));

const answer = (choice: number, totalTokens = 90) =>
  reply({ choice }, totalTokens);

type FakeFetch = ReturnType<typeof vi.fn<typeof fetch>>;

function player(
  fetchImpl: FakeFetch,
  processBudget: LlmProcessBudget = { calls: 0 },
  playStyle: HighLowStyle = style,
) {
  return createHighLowLlmPlayer({
    apiKey: FAKE_KEY,
    fetch: fetchImpl,
    rule: createHighLowRulePlayer(playStyle),
    style: playStyle,
    processBudget,
  });
}

const decideOptions = (signal = new AbortController().signal) => ({
  signal,
  deadlineAt: 10_000,
});

const rulePick = (view: HighLowView) =>
  createHighLowRulePlayer(style).decide(view, decideOptions());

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

const userMessage = (fetchImpl: FakeFetch, call = 0) =>
  sentBody(fetchImpl, call).messages[1].content;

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

describe("the fixtures", () => {
  it("are the turn kinds their names say", () => {
    expect(decisive(closeTurn(), style)).toBe("close");
    expect(decisive(potTurn(), style)).toBe("pot");
    expect(decisive(routineTurn(), style)).toBeNull();
  });
});

describe("the request", () => {
  it("posts one strict, static request asking for the choice alone", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    await player(fetchImpl).decide(closeTurn(), decideOptions());

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(init?.method).toBe("POST");
    const body = sentBody(fetchImpl);
    expect(body.model).toBe(LLM_PLAYER_MODEL);
    expect(body.reasoning_effort).toBe("none");
    expect(body.max_completion_tokens).toBe(LLM_PLAYER_MAX_COMPLETION_TOKENS);
    expect(body.response_format).toEqual(HIGH_LOW_LLM_RESPONSE_FORMAT);
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: {
        name: "high_low_choice",
        strict: true,
        schema: {
          type: "object",
          properties: {
            choice: { type: "integer", minimum: 1, maximum: 3 },
          },
          required: ["choice"],
          additionalProperties: false,
        },
      },
    });
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(body.messages[0].content).toBe(HIGH_LOW_LLM_SYSTEM_PROMPT);
  });

  it("asks for no reason and carries no persona in the system prompt", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    await player(fetchImpl, { calls: 0 }, HARU_HIGH_LOW_STYLE).decide(
      closeTurn(),
      decideOptions(),
    );
    const [system, user] = sentBody(fetchImpl).messages;
    expect(system.content).not.toMatch(/reason|explain|why/i);
    expect(system.content).not.toContain("Haru");
    expect(user.content).toContain(`Play style: ${HARU_HIGH_LOW_STYLE.digest}`);
  });

  it("lists both calls with their exact chance and pay, the run, the cards left and the banked total", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    await player(fetchImpl).decide(closeTurn(), decideOptions());
    expect(userMessage(fetchImpl).split("\n")).toEqual([
      "Run 3. Face-up card: an eight. 27 cards left: 12 higher, 13 lower, 2 the same rank.",
      "This run has no right call yet. Banked this deck: 1450 points.",
      "Options:",
      "1. Higher: wins on 12 of 27 cards (44%), the run then stands at 208 points.",
      "2. Lower: wins on 13 of 27 cards (48%), the run then stands at 192 points.",
      `Play style: ${style.digest}`,
    ]);
  });

  it("lists the cash-out only once the run has a right call", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(3));
    await player(fetchImpl).decide(potTurn(), decideOptions());
    const lines = userMessage(fetchImpl).split("\n");
    expect(lines).toContain(
      "This run has 2 right calls and stands at 320 points. Banked this deck: 1450 points.",
    );
    expect(lines).toContain(
      "1. Higher: wins on 10 of 27 cards (37%), the run then stands at 768 points.",
    );
    expect(lines).toContain(
      "2. Lower: wins on 14 of 27 cards (52%), the run then stands at 549 points.",
    );
    expect(lines).toContain(
      "3. Cash out: banks the run's 320 points for sure and starts a new run on this card.",
    );
  });

  it("offers no cash-out on a close call with no right call", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    await player(fetchImpl).decide(closeTurn(), decideOptions());
    expect(userMessage(fetchImpl)).not.toMatch(/cash out/i);
  });

  it("sends the same system prompt and schema for different turns", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    const llm = player(fetchImpl);
    await llm.decide(closeTurn(), decideOptions());
    await llm.decide(potTurn(), decideOptions());
    const first = sentBody(fetchImpl, 0);
    const second = sentBody(fetchImpl, 1);
    expect(second.messages[1].content).not.toBe(first.messages[1].content);
    expect(second.messages[0]).toEqual(first.messages[0]);
    expect(second.response_format).toEqual(first.response_format);
  });
});

describe("the turns", () => {
  it("decides a routine turn by the rule with no request", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(2));
    const llm = player(fetchImpl);
    await expect(llm.decide(routineTurn(), decideOptions())).resolves.toEqual(
      await rulePick(routineTurn()),
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(llm.usage()).toEqual({ llmCalls: 0, tokens: 0 });
  });

  it.each([
    [1, "higher"],
    [2, "lower"],
  ] as const)(
    "makes choice %i on a close call the %s call, tagged llm",
    async (choice, action) => {
      const fetchImpl = vi.fn<typeof fetch>(async () => answer(choice));
      await expect(
        player(fetchImpl).decide(closeTurn(), decideOptions()),
      ).resolves.toEqual({ action, reason: TURN_REASON.close, by: "llm" });
    },
  );

  it.each([
    [1, "higher"],
    [2, "lower"],
    [3, "cash-out"],
  ] as const)(
    "makes choice %i on a big pot the %s, tagged llm",
    async (choice, action) => {
      const fetchImpl = vi.fn<typeof fetch>(async () => answer(choice));
      await expect(
        player(fetchImpl).decide(potTurn(), decideOptions()),
      ).resolves.toEqual({ action, reason: TURN_REASON.pot, by: "llm" });
    },
  );
});

describe("fallbacks to the rule pick", () => {
  const fellBack = async (view: HighLowView) => ({
    ...(await rulePick(view)),
    by: "fallback",
  });

  it.each([
    ["a cash-out choice with no right call", "invalid choice", 3],
    ["a choice past the options", "invalid choice", 4],
    ["a choice of zero", "invalid choice", 0],
  ])("falls back on %s", async (_name, label, choice) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(choice));
    await expect(
      player(fetchImpl).decide(closeTurn(), decideOptions()),
    ).resolves.toEqual(await fellBack(closeTurn()));
    expect(consoleCalls()).toContain(`rule pick: ${label}`);
  });

  it.each([
    [
      "a refusal",
      "refusal",
      async () => ok(completion(null, { refusal: "I can't help with that." })),
    ],
    [
      "an HTTP error",
      "HTTP 500",
      async () => new Response("oops", { status: 500 }),
    ],
    [
      "a network error",
      "network error",
      async (): Promise<Response> => {
        throw new TypeError("fetch failed");
      },
    ],
    [
      "a reply cut off at the token limit",
      "incomplete reply",
      async () => ok(completion('{"choi', { finish_reason: "length" })),
    ],
    [
      "invalid reply JSON",
      "invalid reply JSON",
      async () => ok(completion("not json")),
    ],
  ])("falls back on %s", async (_name, label, impl) => {
    const fetchImpl = vi.fn<typeof fetch>(impl);
    await expect(
      player(fetchImpl).decide(potTurn(), decideOptions()),
    ).resolves.toEqual(await fellBack(potTurn()));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(consoleCalls()).toContain(`rule pick: ${label}`);
  });

  it("falls back on timeout", async () => {
    vi.useFakeTimers();
    const fetchImpl = hanging();
    let settled = false;
    const pending = player(fetchImpl)
      .decide(closeTurn(), decideOptions())
      .finally(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(LLM_PLAYER_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual(await fellBack(closeTurn()));
    expect(consoleCalls()).toContain("rule pick: timeout");
  });

  it("makes no request when already aborted", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    const controller = new AbortController();
    controller.abort();
    const llm = player(fetchImpl);
    await expect(
      llm.decide(closeTurn(), decideOptions(controller.signal)),
    ).resolves.toEqual(await fellBack(closeTurn()));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(llm.usage().llmCalls).toBe(0);
  });

  it("stops at the per-task cap without a request", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    const budget = { calls: 0 };
    const llm = player(fetchImpl, budget);
    for (let i = 0; i < MAX_LLM_CALLS_PER_TASK; i++) {
      expect((await llm.decide(closeTurn(), decideOptions())).by).toBe("llm");
    }
    await expect(llm.decide(closeTurn(), decideOptions())).resolves.toEqual(
      await fellBack(closeTurn()),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(MAX_LLM_CALLS_PER_TASK);
    expect(llm.usage().llmCalls).toBe(8);
    expect(consoleCalls()).toContain("rule pick: call cap reached");

    // The next deck's player has its own per-task count.
    const next = player(fetchImpl, budget);
    expect((await next.decide(closeTurn(), decideOptions())).by).toBe("llm");
    expect(budget.calls).toBe(MAX_LLM_CALLS_PER_TASK + 1);
  });

  it("stops at the per-process cap without a request", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    const budget = { calls: MAX_LLM_CALLS_PER_PROCESS - 1 };
    expect(
      (await player(fetchImpl, budget).decide(potTurn(), decideOptions())).by,
    ).toBe("llm");
    await expect(
      player(fetchImpl, budget).decide(potTurn(), decideOptions()),
    ).resolves.toEqual(await fellBack(potTurn()));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(budget.calls).toBe(60);
  });
});

describe("no model text leaves the player", () => {
  const said = "the next card is surely a king";

  it.each([
    ["close", closeTurn, { choice: 2, reason: said }],
    ["close", closeTurn, { choice: 1, note: said, mood: said }],
    ["pot", potTurn, { choice: 3, reason: said }],
    ["pot", potTurn, { choice: 1, why: said }],
  ] as const)(
    "gives a %s turn its fixed clause whatever else the reply carries",
    async (kind, view, body) => {
      const fetchImpl = vi.fn<typeof fetch>(async () => reply(body));
      const decision = await player(fetchImpl).decide(view(), decideOptions());
      expect(decision.by).toBe("llm");
      expect(decision.reason).toBe(TURN_REASON[kind]);
      expect(decision.reason).toBe((await rulePick(view())).reason);
      expect(JSON.stringify(decision)).not.toContain(said);
      expect(consoleCalls()).not.toContain(said);
    },
  );
});

describe("usage", () => {
  it("logs each response's usage and sums it per deck", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(answer(1, 30))
      .mockResolvedValueOnce(ok(completion(null, { refusal: "no" }, 45)));
    const llm = player(fetchImpl);
    await llm.decide(closeTurn(), decideOptions());
    await llm.decide(potTurn(), decideOptions());
    expect(llm.usage()).toEqual({ llmCalls: 2, tokens: 75 });
    expect(consoleCalls()).toContain("= 30 tokens (30 this deck)");
    expect(consoleCalls()).toContain("= 45 tokens (75 this deck)");
  });
});

describe("key hygiene", () => {
  it("sends the key only as the bearer token", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => answer(1));
    await player(fetchImpl).decide(closeTurn(), decideOptions());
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
    "keeps the key and the provider's text out of the decision and the console on %s",
    async (_n, impl) => {
      const fetchImpl = vi.fn<typeof fetch>(impl);
      const decision = await player(fetchImpl).decide(
        potTurn(),
        decideOptions(),
      );
      expect(decision.by).toBe("fallback");
      expect(JSON.stringify(decision)).not.toContain(FAKE_KEY);
      expect(JSON.stringify(decision)).not.toContain("Incorrect API key");
      expect(consoleCalls()).not.toContain(FAKE_KEY);
      expect(consoleCalls()).not.toContain("Incorrect API key");
    },
  );
});
