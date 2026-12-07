import { describe, expect, it } from "vitest";
import type { PlayerDecision } from "../player.ts";
import {
  GAME_MAX_TEXT_LENGTH,
  HILO_MAX_POINTS,
  parseGameFrame,
} from "../protocol.ts";
import type { NotifyDraft, SalienceCandidate } from "../lines.ts";
import { GATED_TTL_MS } from "../lines.ts";
import type {
  Call,
  Card,
  HighLowAction,
  HighLowView,
  Settlement,
} from "./deck.ts";
import { TURN_REASON, type DecisiveKind } from "./player.ts";
import {
  callIntent,
  deckStartLine,
  deckStateText,
  decisivePendingDraft,
  rankTurn,
  type Turn,
} from "./salience.ts";

// Spelled out here, apart from the module, so the test checks the words.
const RANK_WORDS: Record<string, string> = {
  "2": "two",
  "3": "three",
  "4": "four",
  "5": "five",
  "6": "six",
  "7": "seven",
  "8": "eight",
  "9": "nine",
  T: "ten",
  J: "jack",
  Q: "queen",
  K: "king",
  A: "ace",
};
const SUIT_WORDS: Record<string, string> = {
  S: "spades",
  H: "hearts",
  D: "diamonds",
  C: "clubs",
};
const ALL_CARDS = Object.keys(RANK_WORDS).flatMap((rank) =>
  Object.keys(SUIT_WORDS).map((suit) => `${rank}${suit}` as Card),
);
const spelled = (card: Card) =>
  `the ${RANK_WORDS[card[0]]} of ${SUIT_WORDS[card[1]]}`;

/** A playing turn on the nine of clubs. */
function turnView(patch: Partial<HighLowView> = {}): HighLowView {
  return {
    run: 4,
    left: 23,
    calls: 23,
    card: "9C",
    higher: 10,
    lower: 9,
    ifHigher: 855,
    ifLower: 950,
    rungs: [150, 450],
    trail: ["5H", "2D"],
    banked: 1200,
    status: "playing",
    revision: 17,
    ...patch,
  };
}

function decision<A extends HighLowAction>(
  action: A,
  by: PlayerDecision<A>["by"] = "rule",
  reason = "a close call",
): PlayerDecision<A> {
  return { action, by, reason };
}

/** Every way a decision can arrive: who decided, and anything in its `reason`. */
function everyDecision<A extends HighLowAction>(action: A) {
  return [
    decision(action, "rule", TURN_REASON.close),
    decision(action, "rule", TURN_REASON.pot),
    decision(action, "llm", TURN_REASON.close),
    decision(action, "llm", "the next card will surely be higher"),
    decision(action, "fallback", TURN_REASON.routine),
    decision(action, "fallback", ""),
  ];
}

function turn(
  settlement: Settlement,
  patch: Partial<Turn> = {},
  view: Partial<HighLowView> = {},
): Turn {
  return {
    view: turnView(view),
    decision: decision("higher"),
    kind: null,
    settlement,
    ...patch,
  };
}

const right = (rungs = [150, 450, 900], banked = 1200): Settlement => ({
  outcome: "correct",
  drawn: "QH",
  rungs,
  banked,
});
const push = (rungs = [150, 450], banked = 1200): Settlement => ({
  outcome: "push",
  drawn: "9H",
  rungs,
  banked,
});
const bust = (rungs = [150, 450], banked = 1200): Settlement => ({
  outcome: "bust",
  drawn: "4S",
  rungs,
  banked,
});
const cashOut = (rungs = [150, 450], banked = 1650): Settlement => ({
  outcome: "banked",
  rungs,
  banked,
});

function notifyFrame(draft: NotifyDraft) {
  return parseGameFrame(
    JSON.stringify({ type: "notify", id: "n-1", sentAt: 1, ...draft }),
  );
}

function contextFrame(text: string) {
  return parseGameFrame(
    JSON.stringify({ type: "context", key: "state", text }),
  );
}

const only = (candidates: SalienceCandidate[]) => {
  expect(candidates).toHaveLength(1);
  return candidates[0];
};

/** A line the next move waits for to its end, keeping its own urgency. */
function expectRoutine(
  candidate: SalienceCandidate,
  urgency: "low" | "normal",
) {
  expect(candidate.gate).toBe("move");
  expect(candidate.toEnd).toBe(true);
  expect(candidate.draft.urgency).toBe(urgency);
  expect(candidate.draft.ttlMs).toBe(GATED_TTL_MS);
  expect(candidate.draft.speak).toBeUndefined();
}

function expectGated(candidate: SalienceCandidate, gate: "move" | "end") {
  expect(candidate.gate).toBe(gate);
  expect(candidate.toEnd).toBe(true);
  expect(candidate.draft.urgency).toBe("high");
  expect(candidate.draft.ttlMs).toBe(GATED_TTL_MS);
  expect(candidate.draft.speak).toBeUndefined();
}

describe("callIntent", () => {
  const kinds: DecisiveKind[] = ["close", "pot"];

  it("is the gated, nervous announcement the card waits for", () => {
    for (const kind of kinds) {
      const intent = callIntent(turnView(), decision("higher"), kind);
      expectGated(intent, "move");
      expect(intent.draft.affectHint).toBe("nervous");
      expect(notifyFrame(intent.draft).success).toBe(true);
    }
  });

  it("names the call, the face-up card, the points riding on it and the kind of turn, to Haru as you", () => {
    expect(callIntent(turnView(), decision("higher"), "close").draft.text).toBe(
      "It is a close call on the nine of clubs: you call higher, with 450 points riding on it.",
    );
    expect(callIntent(turnView(), decision("lower"), "pot").draft.text).toBe(
      "You let your big pot of 450 points ride and call lower on the nine of clubs.",
    );
    // Nothing rides on a fresh run, so it names what the call pays.
    const fresh = turnView({ rungs: [] });
    expect(callIntent(fresh, decision("lower"), "close").draft.text).toBe(
      "It is a close call on the nine of clubs: you call lower, for a payout of 950 points.",
    );
    expect(callIntent(fresh, decision("higher"), "close").draft.text).toBe(
      "It is a close call on the nine of clubs: you call higher, for a payout of 855 points.",
    );
  });

  // A `pot` turn always has a right call; a close call can be a run's first.
  const turns: [HighLowView, DecisiveKind][] = [
    [turnView(), "close"],
    [turnView(), "pot"],
    [turnView({ rungs: [] }), "close"],
  ];

  it("states no outcome and names no card but the face-up one", () => {
    for (const [view, kind] of turns) {
      for (const call of ["higher", "lower"] as const) {
        const { text } = callIntent(view, decision(call), kind).draft;
        expect(text).not.toMatch(
          /\b(will|sure|surely|definitely|certain|win|wins|won|lose|loses|lost|right|wrong|bust|push|came up|turned)\b/i,
        );
        for (const card of ALL_CARDS) {
          if (card !== "9C") expect(text).not.toContain(spelled(card));
        }
      }
    }
  });

  it("is the same text whoever decided, whatever the decision's reason holds", () => {
    for (const [view, kind] of turns) {
      for (const call of ["higher", "lower"] as const) {
        const texts = new Set(
          everyDecision<Call>(call).map(
            (d) => callIntent(view, d, kind).draft.text,
          ),
        );
        expect(texts.size).toBe(1);
      }
    }
  });
});

describe("rankTurn", () => {
  it("tells a routine right call with the streak and the points", () => {
    const line = only(rankTurn(turn(right())));
    expectRoutine(line, "low");
    expect(line.draft.affectHint).toBeUndefined();
    expect(line.draft.text).toBe(
      "You called higher on the nine of clubs and the queen of hearts came up: right, a streak of 3 for 900 points.",
    );
  });

  it("is a relieved high line after a decisive call that came up right", () => {
    for (const kind of ["close", "pot"] as const) {
      const line = only(rankTurn(turn(right(), { kind })));
      expectGated(line, "move");
      expect(line.draft.affectHint).toBe("relieved");
      expect(line.draft.text).toBe(
        "You called higher on the nine of clubs and the queen of hearts came up: right, a streak of 3 for 900 points.",
      );
      expect(line.score).toBeGreaterThan(rankTurn(turn(right()))[0].score);
    }
  });

  it("tells a push as a routine line", () => {
    const line = only(rankTurn(turn(push())));
    expectRoutine(line, "low");
    expect(line.draft.text).toBe(
      "You called higher on the nine of clubs and the nine of hearts came up: a push, so your 450 points stand.",
    );
    const fresh = only(rankTurn(turn(push([]), {}, { rungs: [] })));
    expectRoutine(fresh, "low");
    expect(fresh.draft.text).toBe(
      "You called higher on the nine of clubs and the nine of hearts came up: a push, with nothing won on this run yet.",
    );
  });

  it("tells a push high after a decisive call, and low after a routine one", () => {
    for (const kind of ["close", "pot"] as const) {
      const line = only(rankTurn(turn(push(), { kind })));
      expectGated(line, "move");
      expect(line.draft.text).toBe(
        "You called higher on the nine of clubs and the nine of hearts came up: a push, so your 450 points stand.",
      );
    }
    // A close call on a fresh run: a pot turn always has a right call.
    const fresh = only(
      rankTurn(turn(push([]), { kind: "close" }, { rungs: [] })),
    );
    expectGated(fresh, "move");
    expect(fresh.draft.text).toBe(
      "You called higher on the nine of clubs and the nine of hearts came up: a push, with nothing won on this run yet.",
    );
    expect(fresh.score).toBe(
      rankTurn(turn(push([]), {}, { rungs: [] }))[0].score,
    );
    expectRoutine(only(rankTurn(turn(push(), { kind: null }))), "low");
  });

  it("tells a bust before any right call high after a decisive call, and low after a routine one", () => {
    const decisive = only(
      rankTurn(turn(bust([]), { kind: "close" }, { rungs: [], trail: [] })),
    );
    expectGated(decisive, "move");
    expect(decisive.draft.text).toBe(
      "You called higher on the nine of clubs and the four of spades came up: bust before any right call, so you lose nothing.",
    );
    const routine = only(
      rankTurn(turn(bust([]), { kind: null }, { rungs: [], trail: [] })),
    );
    expectRoutine(routine, "low");
    expect(decisive.score).toBe(routine.score);
  });

  it("never claims points are held on a run with no right call", () => {
    const fresh = turnView({ rungs: [] });
    const texts = [
      callIntent(fresh, decision("higher"), "close").draft.text,
      callIntent(fresh, decision("lower"), "close").draft.text,
      rankTurn(turn(push([]), {}, { rungs: [] }))[0].draft.text,
      rankTurn(turn(bust([]), {}, { rungs: [] }))[0].draft.text,
      deckStateText(fresh),
    ];
    for (const text of texts) {
      expect(text).not.toMatch(
        /riding|at stake|\bstand\b|streak of 0|100 points|your \d/,
      );
    }
  });

  it("gates a bust that loses a right call, naming the points lost and the banked total", () => {
    const line = only(rankTurn(turn(bust())));
    expectGated(line, "move");
    expect(line.draft.affectHint).toBe("sad");
    expect(line.draft.text).toBe(
      "You called higher on the nine of clubs and the four of spades came up: bust, losing 450 points, and your banked total stays 1,200 points.",
    );
  });

  it("leaves a bust before any right call routine and low, on the first call and after a push", () => {
    const first = turn(bust([]), {}, { rungs: [], trail: [] });
    const afterPush = turn(bust([]), {}, { rungs: [], trail: ["9D"] });
    for (const t of [first, afterPush]) {
      const line = only(rankTurn(t));
      expectRoutine(line, "low");
      expect(line.draft.text).toBe(
        "You called higher on the nine of clubs and the four of spades came up: bust before any right call, so you lose nothing.",
      );
    }
  });

  it("gates a happy cash-out, naming the points banked, the streak and the new total", () => {
    const line = only(
      rankTurn(turn(cashOut(), { decision: decision("cash-out") })),
    );
    expectGated(line, "move");
    expect(line.draft.affectHint).toBe("happy");
    expect(line.draft.text).toBe(
      "You cashed out a streak of 2 on the nine of clubs and banked 450 points, for a total of 1,650 points.",
    );
  });

  it("words a cash-out the same whoever decided, whatever the decision's reason holds", () => {
    const texts = new Set(
      everyDecision("cash-out" as const).flatMap((d) =>
        (["close", "pot"] as const).map(
          (kind) =>
            rankTurn(turn(cashOut(), { decision: d, kind }))[0].draft.text,
        ),
      ),
    );
    expect(texts.size).toBe(1);
  });

  it("words a call's result the same whoever decided, whatever the decision's reason holds", () => {
    for (const settlement of [right(), push(), bust(), bust([])]) {
      const texts = new Set(
        everyDecision<Call>("lower").map(
          (d) => rankTurn(turn(settlement, { decision: d }))[0].draft.text,
        ),
      );
      expect(texts.size).toBe(1);
    }
  });

  describe("on the deck's last call", () => {
    const last = (settlement: Settlement, rungs = [150, 450]) =>
      only(rankTurn(turn(settlement, {}, { calls: 1, rungs })));

    it("is the one end line, telling a bust in it", () => {
      const line = last(bust([150, 450], 1200));
      expectGated(line, "end");
      expect(line.draft.affectHint).toBe("sad");
      expect(line.draft.text).toBe(
        "That deck is over: your last call, higher, turned up the four of spades: bust, losing 450 points. You banked 1,200 in all.",
      );
      const fresh = last(bust([], 1200), []);
      expectGated(fresh, "end");
      expect(fresh.draft.text).toBe(
        "That deck is over: your last call, higher, turned up the four of spades: bust before any right call. You banked 1,200 in all.",
      );
    });

    it("tells a right call whose run is banked as it stands", () => {
      const line = last(right([150, 450, 900], 2100));
      expectGated(line, "end");
      expect(line.draft.affectHint).toBe("happy");
      expect(line.draft.text).toBe(
        "That deck is over: your last call, higher, turned up the queen of hearts: right, so your streak of 3 banks 900 points as it stands. You banked 2,100 in all.",
      );
    });

    it("tells a push, banking a run with a right call as it stands", () => {
      expect(last(push([150, 450], 1650)).draft.text).toBe(
        "That deck is over: your last call, higher, turned up the nine of hearts: a push, so your streak of 2 banks 450 points as it stands. You banked 1,650 in all.",
      );
      const fresh = last(push([], 1200), []);
      expectGated(fresh, "end");
      expect(fresh.draft.text).toBe(
        "That deck is over: your last call, higher, turned up the nine of hearts: a push. You banked 1,200 in all.",
      );
    });

    it("leaves a cash-out on the last call a run end, not the deck's", () => {
      const line = only(
        rankTurn(
          turn(cashOut(), { decision: decision("cash-out") }, { calls: 1 }),
        ),
      );
      expectGated(line, "move");
    });
  });
});

describe("deckStartLine", () => {
  it("is a routine, low line on the first face-up card", () => {
    const line = deckStartLine(
      turnView({
        run: 1,
        left: 51,
        calls: 51,
        rungs: [],
        trail: [],
        banked: 0,
      }),
    );
    expectRoutine(line, "low");
    expect(line.draft.text).toBe(
      "You started a new deck on the nine of clubs, with 51 calls to make.",
    );
  });

  it("is today's line for round 1, given or not", () => {
    const view = turnView({
      run: 1,
      left: 51,
      calls: 51,
      rungs: [],
      trail: [],
      banked: 0,
    });
    expect(deckStartLine(view, 1)).toEqual(deckStartLine(view));
  });

  it("opens a later round as one more, naming no card and no call count", () => {
    const line = deckStartLine(
      turnView({
        run: 1,
        left: 51,
        calls: 51,
        rungs: [],
        trail: [],
        banked: 0,
      }),
      2,
    );
    expectRoutine(line, "low");
    expect(line.draft.text).toBe(
      "You still have time for one more round of High-Low, so you started round 2.",
    );
    expect(line.draft.affectHint).toBeUndefined();
  });
});

describe("decisivePendingDraft", () => {
  it("is a face-only, nervous reflex per kind of turn", () => {
    for (const kind of ["close", "pot"] as const) {
      const draft = decisivePendingDraft(kind);
      expect(draft).toMatchObject({
        speak: false,
        affectHint: "nervous",
        ttlMs: 3_000,
      });
      expect(notifyFrame(draft).success).toBe(true);
    }
    expect(decisivePendingDraft("close").text).toBe(
      "It is a close call on this card.",
    );
    expect(decisivePendingDraft("pot").text).toBe(
      "Your big pot is at stake on this card.",
    );
  });
});

describe("deckStateText", () => {
  it("gives the run, the calls left, the face-up card, the streak, the points and the banked total", () => {
    expect(deckStateText(turnView())).toBe(
      "You are on run 4 with 23 calls left: the nine of clubs is face up, a streak of 2 for 450 points, and 1,200 points banked.",
    );
    expect(deckStateText(turnView({ rungs: [] }))).toBe(
      "You are on run 4 with 23 calls left: the nine of clubs is face up, nothing won on this run yet, and 1,200 points banked.",
    );
  });

  it("says when the deck is over", () => {
    expect(
      deckStateText(
        turnView({ status: "over", left: 0, calls: 0, banked: 2100 }),
      ),
    ).toBe("Your deck is over: you banked 2,100 points.");
  });
});

describe("text bounds", () => {
  const MAX_RUNGS = Array.from({ length: 51 }, () => HILO_MAX_POINTS);
  const MAX_BANKED = 51 * HILO_MAX_POINTS;
  const maxPoints = "999,999,999 points";
  const maxTotal = "50,999,999,949";
  const maxBanked = `${maxTotal} points`;
  const big = (card: Card, patch: Partial<HighLowView> = {}) =>
    turnView({
      run: 52,
      left: 51,
      calls: 51,
      card,
      rungs: MAX_RUNGS,
      banked: MAX_BANKED,
      ...patch,
    });

  // Collected rather than asserted one by one: tens of thousands of
  // `expect` calls would slow the suite for nothing.
  const misfits: string[] = [];
  const fits = (text: string, clauses: string[]) => {
    if (
      [...text].length > GAME_MAX_TEXT_LENGTH ||
      clauses.some((clause) => !text.includes(clause))
    ) {
      misfits.push(text);
    }
  };

  it("keeps every line whole within the cap, over every card and the largest numbers", () => {
    let checked = 0;
    for (const card of ALL_CARDS) {
      const face = spelled(card);
      const fresh = big(card, {
        rungs: [],
        ifHigher: HILO_MAX_POINTS,
        ifLower: HILO_MAX_POINTS,
      });
      for (const call of ["higher", "lower"] as const) {
        const intents = [
          callIntent(big(card), decision(call), "close"),
          callIntent(big(card), decision(call), "pot"),
          callIntent(fresh, decision(call), "close"),
        ];
        for (const intent of intents) {
          fits(intent.draft.text, [face, call, maxPoints]);
          expect(notifyFrame(intent.draft).success).toBe(true);
          checked++;
        }
      }
      // "higher" is the longer call, so it alone gives the longest lines.
      const call = "higher";
      for (const drawn of ALL_CARDS) {
        const name = spelled(drawn);
        for (const calls of [51, 1]) {
          // The end line names the card turned, not the one called against,
          // and the total without its unit.
          const tail = calls === 1 ? [maxTotal] : [face];
          const at = (settlement: Settlement) =>
            only(
              rankTurn({
                view: big(card, { calls }),
                decision: decision(call),
                kind: "close",
                settlement: { ...settlement, drawn } as Settlement,
              }),
            ).draft;
          const cases: [NotifyDraft, string[]][] = [
            [
              at(right(MAX_RUNGS, MAX_BANKED)),
              [call, name, "streak of 51", maxPoints, ...tail],
            ],
            [at(push(MAX_RUNGS, MAX_BANKED)), [call, name, maxPoints, ...tail]],
            [
              at(bust(MAX_RUNGS, MAX_BANKED)),
              [call, name, maxPoints, maxTotal, ...tail],
            ],
            [at(bust([], MAX_BANKED)), [call, name, ...tail]],
            [at(push([], MAX_BANKED)), [call, name, ...tail]],
          ];
          for (const [draft, clauses] of cases) {
            fits(draft.text, clauses);
            // Only the text varies with the card turned, so one of the
            // longest names stands for the rest on the wire.
            if (drawn === "QD") {
              expect(notifyFrame(draft).success).toBe(true);
            }
            checked++;
          }
        }
      }
      const banked = only(
        rankTurn({
          view: big(card),
          decision: decision("cash-out"),
          kind: "pot",
          settlement: cashOut(MAX_RUNGS, MAX_BANKED),
        }),
      ).draft;
      fits(banked.text, [face, "streak of 51", maxPoints, maxBanked]);
      expect(notifyFrame(banked).success).toBe(true);

      const start = deckStartLine(big(card)).draft;
      fits(start.text, [face, "51 calls"]);
      expect(notifyFrame(start).success).toBe(true);

      const later = deckStartLine(big(card), 99).draft;
      fits(later.text, ["round 99"]);
      expect(notifyFrame(later).success).toBe(true);

      const states: [string, string[]][] = [
        [
          deckStateText(big(card)),
          ["run 52", "51 calls", face, "streak of 51", maxPoints, maxBanked],
        ],
        [deckStateText(fresh), ["run 52", "51 calls", face, maxBanked]],
        [deckStateText(big(card, { status: "over" })), [maxBanked]],
      ];
      for (const [state, clauses] of states) {
        fits(state, clauses);
        expect(contextFrame(state).success).toBe(true);
      }
      checked += 5;
    }
    for (const kind of ["close", "pot"] as const) {
      expect(notifyFrame(decisivePendingDraft(kind)).success).toBe(true);
    }
    expect(misfits).toEqual([]);
    expect(checked).toBeGreaterThan(25_000);
  });
});
