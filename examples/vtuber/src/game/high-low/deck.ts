// Pure High-Low rules. Imports only the pure PRNG and the protocol's limits so
// the browser can load it too.

import { HILO_BASE_POINTS, HILO_MAX_POINTS } from "../protocol.ts";
import { createRng } from "../rng.ts";

// Aces high: a rank's index is its order.
const RANKS = "23456789TJQKA";
const SUITS = "SHDC";

export type Rank =
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "T"
  | "J"
  | "Q"
  | "K"
  | "A";
export type Suit = "S" | "H" | "D" | "C";
export type Card = `${Rank}${Suit}`;

export type Call = "higher" | "lower";
export type HighLowAction = Call | "cash-out";
export type CallOutcome = "correct" | "push" | "bust";
export type HighLowStatus = "playing" | "over";

/** The turn as the player faces it: everything here is public. */
export interface HighLowView {
  /** The run's number, from 1. */
  run: number;
  /** Cards still in the deck, 0-51. */
  left: number;
  /** Calls still to make, this turn's included; 0 once the deck is over. */
  calls: number;
  /** The face-up card. */
  card: Card;
  /** Cards left above and below `card`; the rest of `left` would push. */
  higher: number;
  lower: number;
  /** The points a right call would make; 0 when that side has no card. */
  ifHigher: number;
  ifLower: number;
  /** The run's points after each right call, oldest first. */
  rungs: number[];
  /** The run's earlier cards, oldest first. */
  trail: Card[];
  banked: number;
  status: HighLowStatus;
  revision: number;
}

/**
 * What an action settled. A bust's `rungs` are the lost run's, though the
 * view after it already starts the next run; `banked` is the total after it.
 */
export type Settlement =
  | { outcome: CallOutcome; drawn: Card; rungs: number[]; banked: number }
  | { outcome: "banked"; rungs: number[]; banked: number };

export type RefuseReason = "no-right-call" | "ended";

export type ApplyResult =
  | { ok: true; settlement: Settlement }
  | { ok: false; reason: RefuseReason };

export interface HighLow {
  view(): HighLowView;
  apply(action: HighLowAction): ApplyResult;
}

const rankOf = (card: Card) => RANKS.indexOf(card[0]);

function shuffledDeck(seed: number): Card[] {
  const rng = createRng(seed);
  const deck: Card[] = [];
  for (const rank of RANKS) {
    for (const suit of SUITS) deck.push(`${rank}${suit}` as Card);
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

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

/**
 * A card in words: "nine of clubs". Spelled out so the voice never reads "9C"
 * letter by letter; the page names a card the same way.
 */
export function cardWords(card: string): string {
  return `${RANK_WORDS[card[0]]} of ${SUIT_WORDS[card[1]]}`;
}

// The multiplier stays unrounded; only the points shown and banked round.
const pointsFor = (multiplier: number) =>
  Math.min(HILO_MAX_POINTS, Math.round(HILO_BASE_POINTS * multiplier));

/** What a right call pays, pushes set aside. */
const fairOdds = (higher: number, lower: number, side: number) =>
  (higher + lower) / side;

/**
 * The calls a deck makes by default; the rest of the 52 stay face down and
 * still count in the odds. Sized in Haru's style (`talkEvery` 3) by the fit
 * test in high-low-timing.simulation.test.ts: the largest count whose longest
 * deck over seeds 1 to 200 ends a minute before its segment does. A style
 * that talks more can overrun the segment, which cancels the deck.
 */
export const HIGH_LOW_CALLS = 20;

export function createHighLow({
  seed,
  calls = HIGH_LOW_CALLS,
}: {
  seed: number;
  calls?: number;
}): HighLow {
  const deck = shuffledDeck(seed);
  let callsLeft = calls;
  let next = 1;
  let card = deck[0];
  let run = 1;
  let multiplier = 1;
  let rungs: number[] = [];
  let trail: Card[] = [];
  let banked = 0;
  let status: HighLowStatus = "playing";
  let revision = 0;

  const odds = () => {
    let higher = 0;
    let lower = 0;
    for (let i = next; i < deck.length; i++) {
      if (rankOf(deck[i]) > rankOf(card)) higher++;
      else if (rankOf(deck[i]) < rankOf(card)) lower++;
    }
    return { higher, lower };
  };

  const startRun = (face: Card) => {
    card = face;
    run++;
    multiplier = 1;
    rungs = [];
    trail = [];
  };

  const bank = () => {
    banked += rungs[rungs.length - 1];
  };

  const view = (): HighLowView => {
    const { higher, lower } = odds();
    const ifRight = (side: number) =>
      side === 0 ? 0 : pointsFor(multiplier * fairOdds(higher, lower, side));
    return {
      run,
      left: deck.length - next,
      calls: callsLeft,
      card,
      higher,
      lower,
      ifHigher: ifRight(higher),
      ifLower: ifRight(lower),
      rungs: [...rungs],
      trail: [...trail],
      banked,
      status,
      revision,
    };
  };

  const cashOut = (): ApplyResult => {
    if (rungs.length === 0) return { ok: false, reason: "no-right-call" };
    const settled = rungs;
    bank();
    startRun(card);
    revision++;
    return {
      ok: true,
      settlement: { outcome: "banked", rungs: [...settled], banked },
    };
  };

  const call = (side: Call): ApplyResult => {
    const { higher, lower } = odds();
    const drawn = deck[next++];
    const diff = rankOf(drawn) - rankOf(card);
    let outcome: CallOutcome;
    let settled = rungs;
    if (diff === 0) {
      outcome = "push";
      trail = [...trail, card];
      card = drawn;
    } else if (diff > 0 === (side === "higher")) {
      outcome = "correct";
      multiplier *= fairOdds(higher, lower, side === "higher" ? higher : lower);
      rungs = [...rungs, pointsFor(multiplier)];
      settled = rungs;
      trail = [...trail, card];
      card = drawn;
    } else {
      outcome = "bust";
      startRun(drawn);
    }
    revision++;
    callsLeft--;
    if (callsLeft === 0) {
      status = "over";
      if (rungs.length > 0) bank();
    }
    return {
      ok: true,
      settlement: { outcome, drawn, rungs: [...settled], banked },
    };
  };

  const apply = (action: HighLowAction): ApplyResult => {
    if (status === "over") return { ok: false, reason: "ended" };
    return action === "cash-out" ? cashOut() : call(action);
  };

  return { view, apply };
}
