import { describe, expect, it } from "vitest";
import { HILO_BASE_POINTS, HILO_MAX_POINTS } from "../protocol.ts";
import {
  createHighLow,
  type Call,
  type Card,
  type HighLow,
  type HighLowAction,
  type Settlement,
} from "./deck.ts";

// Aces high, so a card's index here is its rank.
const RANKS = "23456789TJQKA";
const rankOf = (card: Card) => RANKS.indexOf(card[0]);

function settle(deck: HighLow, action: HighLowAction): Settlement {
  const result = deck.apply(action);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.settlement;
}

/** Turns a whole deck on one seed: the face-up card, then every card drawn. */
function orderOf(seed: number): Card[] {
  const deck = createHighLow({ seed, calls: 51 });
  const order = [deck.view().card];
  for (let i = 0; i < 51; i++) {
    const settlement = settle(deck, "higher");
    if (settlement.outcome === "banked") throw new Error("a call banked");
    order.push(settlement.drawn);
  }
  return order;
}

/** The card the next call turns, read from a twin deck's order. */
const nextOf = (deck: HighLow, order: Card[]) => order[52 - deck.view().left];

/** The call that wins against the next card; a push wins neither, so `higher`. */
function rightCall(deck: HighLow, order: Card[]): Call {
  return rankOf(nextOf(deck, order)) < rankOf(deck.view().card)
    ? "lower"
    : "higher";
}

function wrongCall(deck: HighLow, order: Card[]): Call {
  return rightCall(deck, order) === "higher" ? "lower" : "higher";
}

const isPush = (deck: HighLow, order: Card[]) =>
  rankOf(nextOf(deck, order)) === rankOf(deck.view().card);

/** Calls right until the next card would not push, so the next call can win. */
function skipPushes(deck: HighLow, order: Card[]) {
  while (isPush(deck, order)) settle(deck, "higher");
}

const pointsOf = (rungs: number[]) => rungs.at(-1) ?? HILO_BASE_POINTS;

describe("the deck", () => {
  it("holds 52 distinct cards", () => {
    const order = orderOf(1);
    expect(order).toHaveLength(52);
    expect(new Set(order).size).toBe(52);
    for (const card of order) expect(card).toMatch(/^[2-9TJQKA][SHDC]$/);
  });

  it("repeats its order for one seed and changes it for another", () => {
    expect(orderOf(7)).toEqual(orderOf(7));
    expect(orderOf(8)).not.toEqual(orderOf(7));
  });

  it("ranks aces above kings", () => {
    let checked = 0;
    for (let seed = 1; seed <= 40 && checked === 0; seed++) {
      const order = orderOf(seed);
      const deck = createHighLow({ seed, calls: 51 });
      while (deck.view().status === "playing") {
        const view = deck.view();
        const rest = order.slice(52 - view.left);
        if (view.card[0] === "K" && rest.some((card) => card[0] === "A")) {
          // Only aces beat a king.
          expect(view.higher).toBe(rest.filter((c) => c[0] === "A").length);
          checked++;
        }
        settle(deck, "higher");
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe("the odds", () => {
  it("count the cards left above, below and level with the face-up card, across runs", () => {
    const order = orderOf(3);
    const deck = createHighLow({ seed: 3, calls: 51 });
    let turn = 0;
    while (deck.view().status === "playing") {
      const view = deck.view();
      const rest = order.slice(52 - view.left);
      expect(view.card).toBe(order[51 - view.left]);
      expect(view.left).toBe(51 - turn);
      expect(view.higher).toBe(
        rest.filter((c) => rankOf(c) > rankOf(view.card)).length,
      );
      expect(view.lower).toBe(
        rest.filter((c) => rankOf(c) < rankOf(view.card)).length,
      );
      expect(view.left - view.higher - view.lower).toBe(
        rest.filter((c) => rankOf(c) === rankOf(view.card)).length,
      );
      // Alternate right and wrong so the deck passes through several runs.
      settle(
        deck,
        turn % 3 === 2 ? wrongCall(deck, order) : rightCall(deck, order),
      );
      turn++;
    }
    expect(turn).toBe(51);
    expect(deck.view().run).toBeGreaterThan(3);
  });
});

describe("a call", () => {
  it("that is right multiplies by the fair odds and adds a rung", () => {
    const order = orderOf(1);
    const deck = createHighLow({ seed: 1, calls: 51 });
    skipPushes(deck, order);
    const before = deck.view();
    const call = rightCall(deck, order);
    const side = call === "higher" ? before.higher : before.lower;
    const settlement = settle(deck, call);
    expect(settlement.outcome).toBe("correct");
    const rung = Math.round(
      (HILO_BASE_POINTS * (before.higher + before.lower)) / side,
    );
    expect(settlement.rungs).toEqual([rung]);
    expect(deck.view().rungs).toEqual([rung]);
    expect(rung).toBe(call === "higher" ? before.ifHigher : before.ifLower);
  });

  it("that pushes changes neither the points nor the streak", () => {
    let pushes = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const order = orderOf(seed);
      const deck = createHighLow({ seed, calls: 51 });
      while (deck.view().status === "playing") {
        if (isPush(deck, order) && deck.view().rungs.length > 0) {
          const before = deck.view();
          const settlement = settle(deck, wrongCall(deck, order));
          expect(settlement.outcome).toBe("push");
          expect(settlement.rungs).toEqual(before.rungs);
          const after = deck.view();
          expect(after.rungs).toEqual(before.rungs);
          expect(after.run).toBe(before.run);
          expect(after.trail).toEqual([...before.trail, before.card]);
          pushes++;
        } else {
          settle(deck, rightCall(deck, order));
        }
      }
    }
    expect(pushes).toBeGreaterThan(0);
  });

  it("that is wrong busts, clears the run and starts the next on the busting card", () => {
    const order = orderOf(1);
    const deck = createHighLow({ seed: 1, calls: 51 });
    skipPushes(deck, order);
    settle(deck, rightCall(deck, order));
    skipPushes(deck, order);
    const before = deck.view();
    const drawn = nextOf(deck, order);
    const settlement = settle(deck, wrongCall(deck, order));
    expect(settlement.outcome).toBe("bust");
    const after = deck.view();
    expect(after.run).toBe(before.run + 1);
    expect(after.card).toBe(drawn);
    expect(after.rungs).toEqual([]);
    expect(after.trail).toEqual([]);
    expect(after.banked).toBe(before.banked);
    expect(after.left).toBe(before.left - 1);
  });

  it("on a side with no card can only push or bust", () => {
    let empty = 0;
    for (let seed = 1; seed <= 50; seed++) {
      const deck = createHighLow({ seed, calls: 51 });
      while (deck.view().status === "playing") {
        const { higher, lower } = deck.view();
        if (higher === 0 || lower === 0) {
          const settlement = settle(deck, higher === 0 ? "higher" : "lower");
          expect(["push", "bust"]).toContain(settlement.outcome);
          empty++;
        } else {
          settle(deck, "higher");
        }
      }
    }
    expect(empty).toBeGreaterThan(0);
  });
});

describe("scoring", () => {
  it("starts every run at the base points", () => {
    const order = orderOf(1);
    const deck = createHighLow({ seed: 1, calls: 51 });
    const fresh = (view = deck.view()) => {
      expect(view.rungs).toEqual([]);
      const total = view.higher + view.lower;
      expect(view.ifHigher).toBe(
        view.higher ? Math.round((HILO_BASE_POINTS * total) / view.higher) : 0,
      );
      expect(view.ifLower).toBe(
        view.lower ? Math.round((HILO_BASE_POINTS * total) / view.lower) : 0,
      );
    };
    fresh();
    skipPushes(deck, order);
    settle(deck, rightCall(deck, order));
    skipPushes(deck, order);
    settle(deck, wrongCall(deck, order));
    expect(deck.view().run).toBe(2);
    fresh();
  });

  it("scores a hand-computed three-call run", () => {
    // Seed 1 opens 8S, then KS (higher: 48/24), 7C (lower: 47/43) and 4D
    // (lower: 46/20). 100 x 2 = 200; x 47/43 = 218.6...; x 46/20 = 502.79...
    const deck = createHighLow({ seed: 1, calls: 51 });
    expect(deck.view().card).toBe("8S");
    const outcomes = (["higher", "lower", "lower"] as const).map(
      (call) => settle(deck, call).outcome,
    );
    expect(outcomes).toEqual(["correct", "correct", "correct"]);
    expect(deck.view().rungs).toEqual([200, 219, 503]);
  });

  it("keeps the multiplier unrounded between calls", () => {
    // The same run with the points rounded after each call would end on
    // round(219 x 46/20) = 504, not 503.
    const deck = createHighLow({ seed: 1, calls: 51 });
    settle(deck, "higher");
    settle(deck, "lower");
    const { ifLower, lower, higher } = deck.view();
    expect(Math.round((219 * (higher + lower)) / lower)).toBe(504);
    expect(ifLower).toBe(503);
    expect(settle(deck, "lower").rungs.at(-1)).toBe(503);
  });
});

describe("the cap", () => {
  it("holds a run's points at HILO_MAX_POINTS and banks exactly that", () => {
    const seed = 1;
    const order = orderOf(seed);
    const deck = createHighLow({ seed, calls: 51 });
    while (pointsOf(deck.view().rungs) < HILO_MAX_POINTS) {
      const settlement = settle(deck, rightCall(deck, order));
      expect(settlement.outcome).not.toBe("bust");
      expect(deck.view().status).toBe("playing");
    }
    // Two more right calls past the cap add rungs but no points.
    for (let i = 0; i < 2; i++) {
      skipPushes(deck, order);
      const view = deck.view();
      expect(view.ifHigher).toBe(view.higher ? HILO_MAX_POINTS : 0);
      expect(view.ifLower).toBe(view.lower ? HILO_MAX_POINTS : 0);
      settle(deck, rightCall(deck, order));
      expect(pointsOf(deck.view().rungs)).toBe(HILO_MAX_POINTS);
    }
    const { rungs, banked } = deck.view();
    expect(rungs.every((rung) => Number.isSafeInteger(rung))).toBe(true);
    expect(rungs.every((rung) => rung <= HILO_MAX_POINTS)).toBe(true);
    const settlement = settle(deck, "cash-out");
    expect(settlement.banked).toBe(banked + HILO_MAX_POINTS);
    expect(Number.isSafeInteger(deck.view().banked)).toBe(true);
  });
});

describe("a settlement", () => {
  it("of a call gives the card turned, the outcome, the settled run and the total", () => {
    const order = orderOf(1);
    const deck = createHighLow({ seed: 1, calls: 51 });
    skipPushes(deck, order);
    const right = deck.view();
    const call = rightCall(deck, order);
    const drawn = nextOf(deck, order);
    expect(settle(deck, call)).toEqual({
      outcome: "correct",
      drawn,
      rungs: [call === "higher" ? right.ifHigher : right.ifLower],
      banked: 0,
    });

    skipPushes(deck, order);
    const lost = deck.view().rungs;
    const busting = nextOf(deck, order);
    // A bust reports the lost run's rungs, though the view starts a fresh run.
    expect(settle(deck, wrongCall(deck, order))).toEqual({
      outcome: "bust",
      drawn: busting,
      rungs: lost,
      banked: 0,
    });
    expect(deck.view().rungs).toEqual([]);
  });

  it("of a cash-out gives the banked run and the new total", () => {
    const order = orderOf(1);
    const deck = createHighLow({ seed: 1, calls: 51 });
    skipPushes(deck, order);
    settle(deck, rightCall(deck, order));
    const { rungs } = deck.view();
    expect(settle(deck, "cash-out")).toEqual({
      outcome: "banked",
      rungs,
      banked: pointsOf(rungs),
    });
  });
});

describe("a cash-out", () => {
  it("is refused before a right call", () => {
    const deck = createHighLow({ seed: 1, calls: 51 });
    const fresh = deck.view();
    expect(deck.apply("cash-out")).toEqual({
      ok: false,
      reason: "no-right-call",
    });
    expect(deck.view()).toEqual(fresh);

    // A push is not a right call either.
    let pushed = false;
    for (let seed = 1; seed <= 40 && !pushed; seed++) {
      const twin = orderOf(seed);
      const other = createHighLow({ seed, calls: 51 });
      while (other.view().status === "playing" && !pushed) {
        if (other.view().rungs.length === 0 && isPush(other, twin)) {
          settle(other, "higher");
          expect(other.apply("cash-out")).toEqual({
            ok: false,
            reason: "no-right-call",
          });
          pushed = true;
        } else {
          settle(other, wrongCall(other, twin));
        }
      }
    }
    expect(pushed).toBe(true);
  });

  it("banks the run's points, starts the next run on the same card and turns no card", () => {
    const order = orderOf(1);
    const deck = createHighLow({ seed: 1, calls: 51 });
    skipPushes(deck, order);
    settle(deck, rightCall(deck, order));
    skipPushes(deck, order);
    settle(deck, rightCall(deck, order));
    const before = deck.view();
    expect(before.rungs).toHaveLength(2);
    settle(deck, "cash-out");
    const after = deck.view();
    expect(after.banked).toBe(before.banked + pointsOf(before.rungs));
    expect(after.card).toBe(before.card);
    expect(after.left).toBe(before.left);
    expect(after.higher).toBe(before.higher);
    expect(after.lower).toBe(before.lower);
    expect(after.run).toBe(before.run + 1);
    expect(after.rungs).toEqual([]);
    expect(after.trail).toEqual([]);
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(after.status).toBe("playing");
  });
});

describe("the end", () => {
  it("comes on the last call", () => {
    const deck = createHighLow({ seed: 5, calls: 51 });
    for (let i = 0; i < 50; i++) {
      settle(deck, "higher");
      expect(deck.view().status).toBe("playing");
    }
    settle(deck, "higher");
    const view = deck.view();
    expect(view.status).toBe("over");
    expect(view.left).toBe(0);
  });

  it("banks a live run that has a right call", () => {
    const order = orderOf(2);
    const deck = createHighLow({ seed: 2, calls: 51 });
    let last: Settlement | undefined;
    while (deck.view().status === "playing") {
      last = settle(deck, rightCall(deck, order));
    }
    expect(last?.outcome).not.toBe("bust");
    const { rungs } = deck.view();
    expect(rungs.length).toBeGreaterThan(0);
    expect(deck.view().banked).toBe(pointsOf(rungs));
    expect(last?.banked).toBe(pointsOf(rungs));
  });

  it("banks nothing for a run with no right call", () => {
    const order = orderOf(2);
    const deck = createHighLow({ seed: 2, calls: 51 });
    let last: Settlement | undefined;
    while (deck.view().status === "playing") {
      last = settle(deck, wrongCall(deck, order));
    }
    expect(last?.outcome).not.toBe("correct");
    expect(deck.view().banked).toBe(0);
    expect(last?.banked).toBe(0);
  });

  it("refuses every action after it", () => {
    const deck = createHighLow({ seed: 5, calls: 51 });
    while (deck.view().status === "playing") settle(deck, "higher");
    const over = deck.view();
    for (const action of ["higher", "lower", "cash-out"] as const) {
      expect(deck.apply(action)).toEqual({ ok: false, reason: "ended" });
    }
    expect(deck.view()).toEqual(over);
  });
});

describe("a deck of three calls", () => {
  // The first four cards of seed 1 never push, so every call here settles right.
  const order = orderOf(1);
  const shortDeck = () => createHighLow({ seed: 1, calls: 3 });

  it("ends on the third call, not when the cards run out", () => {
    const deck = shortDeck();
    expect(deck.view().calls).toBe(3);
    settle(deck, rightCall(deck, order));
    settle(deck, rightCall(deck, order));
    expect(deck.view().status).toBe("playing");
    expect(deck.view().calls).toBe(1);
    settle(deck, rightCall(deck, order));
    expect(deck.view().status).toBe("over");
    expect(deck.view().calls).toBe(0);
    expect(deck.apply("higher")).toEqual({ ok: false, reason: "ended" });
  });

  it("spends no call on a cash-out", () => {
    const deck = shortDeck();
    settle(deck, rightCall(deck, order));
    expect(deck.view().calls).toBe(2);
    expect(settle(deck, "cash-out").outcome).toBe("banked");
    expect(deck.view().calls).toBe(2);
    expect(deck.view().status).toBe("playing");
  });

  it("banks a live run with a right call as it stands", () => {
    const deck = shortDeck();
    let last: Settlement | undefined;
    for (let i = 0; i < 3; i++) last = settle(deck, rightCall(deck, order));
    const { rungs, banked } = deck.view();
    expect(rungs).toHaveLength(3);
    expect(banked).toBe(pointsOf(rungs));
    expect(last?.banked).toBe(banked);
  });

  it("leaves the unseen cards in the odds", () => {
    const deck = shortDeck();
    for (let i = 0; i < 3; i++) settle(deck, rightCall(deck, order));
    const view = deck.view();
    expect(view.left).toBe(48);
    expect(view.higher + view.lower).toBeLessThanOrEqual(48);
    expect(view.higher + view.lower).toBeGreaterThan(40);
  });
});
