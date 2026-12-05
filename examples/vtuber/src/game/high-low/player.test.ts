import { describe, expect, it, vi } from "vitest";
import { createHybridPlayer, type PlayerDecision } from "../player.ts";
import { HARU_HIGH_LOW_STYLE } from "../../app/lib/character";
import { createHighLow, type HighLowAction, type HighLowView } from "./deck.ts";
import {
  createHighLowRulePlayer,
  decisive,
  legalActions,
  SURE_CALL,
  type HighLowPlayer,
} from "./player.ts";
import type { HighLowStyle } from "./style.ts";

const style: HighLowStyle = {
  digest: "Careful.",
  hesitationMs: 2500,
  closeMargin: 0.1,
  bigPot: 300,
  talkEvery: 3,
};

/** A playing turn on the eight of spades; `higher` and `lower` are what matter. */
function turn(patch: Partial<HighLowView> = {}): HighLowView {
  return {
    run: 1,
    left: 40,
    calls: 40,
    card: "8S",
    higher: 20,
    lower: 16,
    ifHigher: 180,
    ifLower: 225,
    rungs: [],
    trail: [],
    banked: 0,
    status: "playing",
    revision: 3,
    ...patch,
  };
}

const decideOptions = () => ({
  signal: new AbortController().signal,
  deadlineAt: 10_000,
});

const rule = createHighLowRulePlayer(style);
const decideRule = (view: HighLowView) => rule.decide(view, decideOptions());

describe("decisive", () => {
  it("is close when the two chances are within the margin", () => {
    // 11 against 9 is 0.55 against 0.45: exactly the margin.
    expect(decisive(turn({ higher: 11, lower: 9 }), style)).toBe("close");
    expect(decisive(turn({ higher: 10, lower: 10 }), style)).toBe("close");
    expect(decisive(turn({ higher: 9, lower: 11 }), style)).toBe("close");
  });

  it("is not close outside the margin", () => {
    expect(decisive(turn({ higher: 12, lower: 9 }), style)).toBeNull();
    expect(decisive(turn({ higher: 9, lower: 12 }), style)).toBeNull();
    expect(
      decisive(turn({ higher: 11, lower: 9 }), { ...style, closeMargin: 0 }),
    ).toBeNull();
  });

  it("is never close when one side has no card", () => {
    const wide = { ...style, closeMargin: 0.3 };
    expect(decisive(turn({ higher: 1, lower: 0 }), wide)).toBeNull();
    expect(decisive(turn({ higher: 0, lower: 1 }), wide)).toBeNull();
    expect(
      decisive(turn({ higher: 1, lower: 0 }), { ...style, closeMargin: 1 }),
    ).toBeNull();
  });

  it("is pot with a right call, at least bigPot points and an unsure call", () => {
    // 15 against 5 is 0.75, under SURE_CALL.
    expect(
      decisive(turn({ higher: 15, lower: 5, rungs: [150, 300] }), style),
    ).toBe("pot");
    expect(decisive(turn({ higher: 5, lower: 15, rungs: [4000] }), style)).toBe(
      "pot",
    );
  });

  it("is not pot without a right call", () => {
    expect(
      decisive(turn({ higher: 15, lower: 5, rungs: [] }), {
        ...style,
        bigPot: 100,
      }),
    ).toBeNull();
  });

  it("is not pot under bigPot points", () => {
    expect(
      decisive(turn({ higher: 15, lower: 5, rungs: [299] }), style),
    ).toBeNull();
  });

  it("is not pot when the likelier call wins SURE_CALL or more", () => {
    expect(SURE_CALL).toBe(0.8);
    // 16 against 4 is exactly 0.8.
    expect(
      decisive(turn({ higher: 16, lower: 4, rungs: [500] }), style),
    ).toBeNull();
    expect(
      decisive(turn({ higher: 4, lower: 16, rungs: [500] }), style),
    ).toBeNull();
    expect(
      decisive(turn({ higher: 9, lower: 0, rungs: [500] }), style),
    ).toBeNull();
  });

  it("ignores pushes", () => {
    // 11 against 9 with 20 cards that push is still 0.55 against 0.45.
    expect(decisive(turn({ higher: 11, lower: 9, left: 40 }), style)).toBe(
      "close",
    );
    expect(decisive(turn({ higher: 11, lower: 9, left: 20 }), style)).toBe(
      "close",
    );
  });

  it("calls a run of bigPot points on an even call pot, not close", () => {
    expect(decisive(turn({ higher: 10, lower: 10, rungs: [300] }), style)).toBe(
      "pot",
    );
  });

  it("is null with no card above or below, whatever the run holds", () => {
    for (const rungs of [[], [150], [300], [999_999_999]]) {
      const view = turn({ higher: 0, lower: 0, left: 2, rungs });
      expect(decisive(view, style)).toBeNull();
      expect(decisive(view, { ...style, closeMargin: 0.3, bigPot: 100 })).toBe(
        null,
      );
    }
    expect(
      decisive(turn({ higher: 0, lower: 0, left: 0, status: "over" }), style),
    ).toBeNull();
  });
});

describe("legalActions", () => {
  it("offers both calls, and a cash-out once the run has a right call", () => {
    expect(legalActions(turn())).toEqual(["higher", "lower"]);
    expect(legalActions(turn({ rungs: [150] }))).toEqual([
      "higher",
      "lower",
      "cash-out",
    ]);
  });

  it("offers nothing once the deck is over", () => {
    expect(
      legalActions(turn({ status: "over", left: 0, rungs: [150] })),
    ).toEqual([]);
  });
});

describe("createHighLowRulePlayer", () => {
  it("takes the likelier call", async () => {
    expect((await decideRule(turn({ higher: 30, lower: 5 }))).action).toBe(
      "higher",
    );
    expect((await decideRule(turn({ higher: 5, lower: 30 }))).action).toBe(
      "lower",
    );
    expect((await decideRule(turn({ higher: 0, lower: 3 }))).action).toBe(
      "lower",
    );
  });

  it("calls higher on a tie and when only pushes are left", async () => {
    expect((await decideRule(turn({ higher: 10, lower: 10 }))).action).toBe(
      "higher",
    );
    expect(
      (await decideRule(turn({ higher: 0, lower: 0, left: 2, rungs: [500] })))
        .action,
    ).toBe("higher");
  });

  it("cashes out on a pot turn, the even call at bigPot included", async () => {
    expect(
      await decideRule(turn({ higher: 15, lower: 5, rungs: [150, 300] })),
    ).toMatchObject({ action: "cash-out", by: "rule" });
    expect(
      (await decideRule(turn({ higher: 10, lower: 10, rungs: [300] }))).action,
    ).toBe("cash-out");
  });

  it("never cashes out on another turn", async () => {
    for (const view of [
      turn({ higher: 16, lower: 4, rungs: [5000] }),
      turn({ higher: 10, lower: 10, rungs: [299] }),
      turn({ higher: 0, lower: 0, left: 2, rungs: [5000] }),
      turn({ higher: 20, lower: 16, rungs: [150] }),
    ]) {
      expect((await decideRule(view)).action).not.toBe("cash-out");
    }
  });

  it("gives the same answer for the same view", async () => {
    const view = turn({ higher: 11, lower: 9, rungs: [200] });
    const first = await decideRule(view);
    expect(await decideRule(view)).toEqual(first);
    expect(
      await createHighLowRulePlayer(style).decide(view, decideOptions()),
    ).toEqual(first);
  });

  it("gives one fixed reason per kind of turn, with no digit or card name", async () => {
    const reasonOf = async (view: HighLowView) =>
      (await decideRule(view)).reason;
    const routine = [
      await reasonOf(turn({ higher: 30, lower: 5 })),
      await reasonOf(turn({ higher: 5, lower: 30, card: "KH", rungs: [120] })),
      await reasonOf(turn({ higher: 0, lower: 0, left: 1 })),
    ];
    const close = [
      await reasonOf(turn({ higher: 10, lower: 10 })),
      await reasonOf(turn({ higher: 9, lower: 11, card: "2C", rungs: [150] })),
    ];
    const pot = [
      await reasonOf(turn({ higher: 10, lower: 10, rungs: [300] })),
      await reasonOf(turn({ higher: 5, lower: 15, card: "AD", rungs: [9000] })),
    ];
    for (const group of [routine, close, pot]) {
      expect(new Set(group).size).toBe(1);
    }
    expect(new Set([routine[0], close[0], pot[0]]).size).toBe(3);
    for (const reason of [routine[0], close[0], pot[0]]) {
      expect(reason).not.toBe("");
      expect(reason).not.toMatch(/\d/);
      expect(reason).not.toMatch(
        /\b(ace|king|queen|jack|ten|two|three|four|five|six|seven|eight|nine|spades?|hearts?|diamonds?|clubs?)\b/i,
      );
    }
  });
});

describe("the hybrid's gate", () => {
  it("asks the LLM on decisive turns only", async () => {
    const llmDecision: PlayerDecision<HighLowAction> = {
      action: "lower",
      reason: "a close call",
      by: "llm",
    };
    const llmDecide = vi.fn(async () => llmDecision);
    const llm: HighLowPlayer = { decide: llmDecide };
    const player = createHybridPlayer({
      rule,
      llm,
      shouldUseLlm: (view: HighLowView) => decisive(view, style) !== null,
    });

    const routine = turn({ higher: 30, lower: 5 });
    expect((await player.decide(routine, decideOptions())).by).toBe("rule");
    expect(llmDecide).not.toHaveBeenCalled();

    const close = turn({ higher: 10, lower: 10 });
    const pot = turn({ higher: 15, lower: 5, rungs: [400] });
    expect(await player.decide(close, decideOptions())).toBe(llmDecision);
    expect(await player.decide(pot, decideOptions())).toBe(llmDecision);
    expect(llmDecide).toHaveBeenCalledTimes(2);
  });
});

describe("Haru's style on seeds 1 to 1,000", () => {
  const CALL_CAP = 8;
  const DECKS = 1000;

  async function playDeck(seed: number) {
    const deck = createHighLow({ seed });
    const player = createHighLowRulePlayer(HARU_HIGH_LOW_STYLE);
    const tally = {
      close: 0,
      pot: 0,
      routine: 0,
      cashOuts: 0,
      bustsAfterRight: 0,
      bustsBeforeRight: 0,
    };
    for (let view = deck.view(); view.status === "playing"; ) {
      const kind = decisive(view, HARU_HIGH_LOW_STYLE);
      if (kind === null) tally.routine++;
      else tally[kind]++;
      const { action } = await player.decide(view, decideOptions());
      const result = deck.apply(action);
      if (!result.ok) throw new Error(`refused: ${result.reason}`);
      const { outcome } = result.settlement;
      if (outcome === "banked") tally.cashOuts++;
      if (outcome === "bust") {
        if (view.rungs.length > 0) tally.bustsAfterRight++;
        else tally.bustsBeforeRight++;
      }
      view = deck.view();
    }
    return { ...tally, banked: deck.view().banked };
  }

  it("plays each deck to the figures the README quotes", async () => {
    const decks: Awaited<ReturnType<typeof playDeck>>[] = [];
    for (let seed = 1; seed <= DECKS; seed++) decks.push(await playDeck(seed));
    const mean = (pick: (d: (typeof decks)[number]) => number) =>
      decks.reduce((sum, d) => sum + pick(d), 0) / DECKS;

    const figures = {
      close: mean((d) => d.close),
      pot: mean((d) => d.pot),
      decisive: mean((d) => d.close + d.pot),
      overCap: mean((d) => (d.close + d.pot > CALL_CAP ? 1 : 0)),
      cashOuts: mean((d) => d.cashOuts),
      bustsAfterRight: mean((d) => d.bustsAfterRight),
      bustsBeforeRight: mean((d) => d.bustsBeforeRight),
      routine: mean((d) => d.routine),
      banked: mean((d) => d.banked),
    };
    // Literals from the first run: the means of whole counts over 1,000 decks
    // are exact in thousandths, so any change to the rules or the style shows.
    expect(figures).toEqual({
      close: 4.697,
      pot: 3.317,
      decisive: 8.014,
      overCap: 0.414,
      cashOuts: 3.317,
      bustsAfterRight: 7.598,
      bustsBeforeRight: 2.596,
      routine: 46.303,
      banked: 1476.715,
    });
  });
});
