// High-Low's lines, worded in the second person ("you" is Haru calling the
// cards). Pure: no clock and no ids; the outbox stamps, paces and sends the
// drafts. No model text is spoken: every line is built from the action and
// the deck, so it reads the same whoever decided, and a decision's `reason`
// is never read.
//
// The game waits for a decisive call's announcement before the card turns,
// and for a cash-out and a bust that loses a right call before the next run
// shows; the deck's end line outlives the task. Every other line is routine.

import type { PlayerDecision } from "../player.ts";
import { gated, spoken } from "../lines.ts";
import type { NotifyDraft, SalienceCandidate } from "../lines.ts";
import type {
  Call,
  Card,
  HighLowAction,
  HighLowView,
  Settlement,
} from "./deck.ts";
import type { DecisiveKind } from "./player.ts";

export const DECISIVE_PENDING_TTL_MS = 3_000;

/** One move of a deck: the action, the turn view it faced and what it settled. */
export interface Turn {
  /** The turn view before the action. */
  view: HighLowView;
  decision: PlayerDecision<HighLowAction>;
  /** Derived by the match from the odds and the pot, never from the player. */
  kind: DecisiveKind | null;
  settlement: Settlement;
}

// Deck end > bust of a right call > cash-out > announcement > decisive right
// call > routine right call > bust before a right call > push > deck start.
const SCORE_END = 100;
const SCORE_BUST = 90;
const SCORE_CASH_OUT = 80;
const SCORE_CALL = 60;
const SCORE_DECISIVE_RIGHT = 50;
const SCORE_RIGHT = 30;
const SCORE_EMPTY_BUST = 25;
const SCORE_PUSH = 20;
const SCORE_START = 10;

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

// Spelled out so the voice never reads "9C" letter by letter.
const cardName = (card: Card) =>
  `the ${RANK_WORDS[card[0]]} of ${SUIT_WORDS[card[1]]}`;
const points = (n: number) => `${n.toLocaleString("en-US")} points`;
/** The run's points; only for a run with a right call. */
const won = (rungs: readonly number[]) => points(rungs[rungs.length - 1]);
// A run's base is no points held: a bust before a right call loses nothing,
// so no line quotes it as at stake.
const NOTHING_WON = "nothing won on this run yet";

/** The announcement before a decisive call's card turns. It states no outcome. */
export function callIntent(
  view: HighLowView,
  decision: PlayerDecision<Call>,
  kind: DecisiveKind,
): SalienceCandidate {
  const card = cardName(view.card);
  const call = decision.action;
  // A `pot` turn always has a right call; a close call on a fresh run names
  // what the call pays instead, as nothing rides on it.
  const stake =
    view.rungs.length > 0
      ? `with ${won(view.rungs)} riding on it`
      : `for a payout of ${points(call === "higher" ? view.ifHigher : view.ifLower)}`;
  const text =
    kind === "pot"
      ? `You let your big pot of ${won(view.rungs)} ride and call ${call} on ${card}.`
      : `It is a close call on ${card}: you call ${call}, ${stake}.`;
  return gated(spoken(SCORE_CALL, "high", text, "nervous"), "move");
}

/** The one candidate line for an applied action. */
export function rankTurn({
  view,
  decision,
  kind,
  settlement,
}: Turn): SalienceCandidate[] {
  const { rungs, banked } = settlement;
  const streak = `streak of ${rungs.length}`;
  if (settlement.outcome === "banked") {
    const text = `You cashed out a ${streak} on ${cardName(view.card)} and banked ${won(rungs)}, for a total of ${points(banked)}.`;
    return [gated(spoken(SCORE_CASH_OUT, "high", text, "happy"), "move")];
  }

  const drawn = cardName(settlement.drawn);
  // A call on the last card ends the deck; a cash-out turns no card.
  if (view.left === 1) {
    let result: string;
    if (settlement.outcome === "bust") {
      result =
        rungs.length > 0
          ? `bust, losing ${won(rungs)}`
          : "bust before any right call";
    } else {
      result = settlement.outcome === "correct" ? "right" : "a push";
      // A run with a right call is banked as it stands; a right call always has one.
      if (rungs.length > 0) {
        result += `, so your ${streak} banks ${won(rungs)} as it stands`;
      }
    }
    // Names the card turned, not the one called against, and the total
    // without its unit, so the longest case fits the cap whole.
    const text = `That deck is over: your last call, ${decision.action}, turned up ${drawn}: ${result}. You banked ${banked.toLocaleString("en-US")} in all.`;
    const affect =
      settlement.outcome === "bust" ? "sad" : banked > 0 ? "happy" : undefined;
    return [gated(spoken(SCORE_END, "high", text, affect), "end")];
  }

  const called = `You called ${decision.action} on ${cardName(view.card)} and ${drawn} came up`;
  if (settlement.outcome === "correct") {
    const text = `${called}: right, a ${streak} for ${won(rungs)}.`;
    return [
      kind === null
        ? spoken(SCORE_RIGHT, "low", text)
        : spoken(SCORE_DECISIVE_RIGHT, "normal", text, "relieved"),
    ];
  }
  if (settlement.outcome === "push") {
    const text =
      rungs.length > 0
        ? `${called}: a push, so your ${won(rungs)} stand.`
        : `${called}: a push, with ${NOTHING_WON}.`;
    return [spoken(SCORE_PUSH, "low", text)];
  }
  if (rungs.length === 0) {
    // Loses nothing, and the next run can bust the same way: waiting on these
    // would chain lines about nothing.
    const text = `${called}: bust before any right call, so you lose nothing.`;
    return [spoken(SCORE_EMPTY_BUST, "low", text)];
  }
  const text = `${called}: bust, losing ${won(rungs)}, and your banked total stays ${points(banked)}.`;
  return [gated(spoken(SCORE_BUST, "high", text, "sad"), "move")];
}

/** The routine line on a deck's first face-up card. */
export function deckStartLine(view: HighLowView): SalienceCandidate {
  return spoken(
    SCORE_START,
    "low",
    `You started a new deck on ${cardName(view.card)}, with ${view.left} cards to call.`,
  );
}

/** The face-only reflex sent when a decisive turn begins; it is never spoken. */
export function decisivePendingDraft(kind: DecisiveKind): NotifyDraft {
  return {
    urgency: "normal",
    ttlMs: DECISIVE_PENDING_TTL_MS,
    text:
      kind === "pot"
        ? "Your big pot is at stake on this card."
        : "It is a close call on this card.",
    affectHint: "nervous",
    speak: false,
  };
}

/** The one `state` context line, at most `GAME_MAX_TEXT_LENGTH` code points. */
export function deckStateText(view: HighLowView): string {
  if (view.status === "over") {
    return `Your deck is over: every card is turned, and you banked ${points(view.banked)}.`;
  }
  const run =
    view.rungs.length > 0
      ? `a streak of ${view.rungs.length} for ${won(view.rungs)}`
      : NOTHING_WON;
  // The line has no free text; the bounds test pins the longest case.
  return `You are on run ${view.run} with ${view.left} cards left: ${cardName(view.card)} is face up, ${run}, and ${points(view.banked)} banked.`;
}
