// High-Low's lines, worded in the second person ("you" is Haru calling the
// cards). Pure: no clock and no ids; the outbox stamps, paces and sends the
// drafts. No model text is spoken: every line is built from the action and
// the deck, so it reads the same whoever decided, and a decision's `reason`
// is never read.
//
// The game waits for every line, to its end: the next turn begins only once
// the line about the last one is over, or was never started. A game line is
// sent only with no line in flight or queued, so urgency decides only against
// a line that arrives after it, and `high` keeps the line's place. The deck's
// end line outlives the task.
//
// A later round's start line is told from the start request's round, and its
// words about time are the sender's claim: the game never measures the show.

import type { PlayerDecision } from "../player.ts";
import { spoken, waited } from "../lines.ts";
import type { NotifyDraft, SalienceCandidate } from "../lines.ts";
import type {
  Call,
  Card,
  HighLowAction,
  HighLowView,
  Settlement,
} from "./deck.ts";
import { cardWords } from "./deck.ts";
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

const cardName = (card: Card) => `the ${cardWords(card)}`;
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
  return waited(spoken(SCORE_CALL, "high", text, "nervous"));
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
    return [waited(spoken(SCORE_CASH_OUT, "high", text, "happy"))];
  }

  const drawn = cardName(settlement.drawn);
  // The last call ends the deck; a cash-out uses no call.
  if (view.calls === 1) {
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
    return [waited(spoken(SCORE_END, "high", text, affect), "end")];
  }

  const called = `You called ${decision.action} on ${cardName(view.card)} and ${drawn} came up`;
  // An announced call's result is `high` as its announcement is, whatever it
  // turns up, and so is every bust: a viewer's message that arrives after it
  // would otherwise be answered first and leave the result to go stale in the
  // queue. Only a routine right call and a routine push stay `low`.
  if (settlement.outcome === "correct") {
    const text = `${called}: right, a ${streak} for ${won(rungs)}.`;
    return [
      waited(
        kind === null
          ? spoken(SCORE_RIGHT, "low", text)
          : spoken(SCORE_DECISIVE_RIGHT, "high", text, "relieved"),
      ),
    ];
  }
  if (settlement.outcome === "push") {
    const text =
      rungs.length > 0
        ? `${called}: a push, so your ${won(rungs)} stand.`
        : `${called}: a push, with ${NOTHING_WON}.`;
    return [waited(spoken(SCORE_PUSH, kind === null ? "low" : "high", text))];
  }
  if (rungs.length === 0) {
    const text = `${called}: bust before any right call, so you lose nothing.`;
    return [waited(spoken(SCORE_EMPTY_BUST, "high", text))];
  }
  const text = `${called}: bust, losing ${won(rungs)}, and your banked total stays ${points(banked)}.`;
  return [waited(spoken(SCORE_BUST, "high", text, "sad"))];
}

const callsLeft = (calls: number) =>
  calls === 1 ? "1 call" : `${calls} calls`;

/**
 * The deck's first line, `high` like every line the game always sends. A
 * later round names none of the deck's
 * facts: going on is its one fact, and the `state` sent just before it has
 * the card.
 */
export function deckStartLine(view: HighLowView, round = 1): SalienceCandidate {
  const text =
    round === 1
      ? `You started a new deck on ${cardName(view.card)}, with ${callsLeft(view.calls)} to make.`
      : `You still have time for one more round of High-Low, so you started round ${round}.`;
  return waited(spoken(SCORE_START, "high", text));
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
    return `Your deck is over: you banked ${points(view.banked)}.`;
  }
  const run =
    view.rungs.length > 0
      ? `a streak of ${view.rungs.length} for ${won(view.rungs)}`
      : NOTHING_WON;
  // The line has no free text; the bounds test pins the longest case.
  return `You are on run ${view.run} with ${callsLeft(view.calls)} left: ${cardName(view.card)} is face up, ${run}, and ${points(view.banked)} banked.`;
}
