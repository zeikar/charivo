// High-Low's players. Every card turned is public, so the view carries the
// exact odds and the player needs no analysis beside it. Whether a turn is
// decisive is derived from the odds and the pot, never from the player.

import type { PlayerBrain } from "../player.ts";
import type { HighLowAction, HighLowView } from "./deck.ts";
import type { HighLowStyle } from "./style.ts";

export type HighLowPlayer = PlayerBrain<HighLowView, HighLowAction>;

/** From this chance, pushes aside, the likelier call no longer puts a big pot at stake. */
export const SURE_CALL = 0.8;

export type DecisiveKind = "close" | "pot";

/**
 * A decision's `reason` per kind of turn. It names the kind and nothing the
 * model wrote, so it is the same whoever decided.
 */
export const TURN_REASON: Record<DecisiveKind | "routine", string> = {
  routine: "the likelier call",
  close: "a close call",
  pot: "a big pot at stake",
};

/**
 * `pot` when the run has a right call, at least `bigPot` points and the
 * likelier call wins under `SURE_CALL`; else `close` when both calls can win
 * and their chances differ by at most `closeMargin`; else null. Chances set
 * pushes aside, and a turn where every card pushes is never decisive.
 */
export function decisive(
  view: HighLowView,
  style: HighLowStyle,
): DecisiveKind | null {
  const { higher, lower, rungs } = view;
  const live = higher + lower;
  if (live === 0) return null;
  // One division each, so a chance on the boundary (16 of 20, a 2-card gap in
  // 20) rounds to the same double as the literal it is compared with.
  const likelier = Math.max(higher, lower) / live;
  const points = rungs[rungs.length - 1] ?? 0;
  if (rungs.length > 0 && points >= style.bigPot && likelier < SURE_CALL) {
    return "pot";
  }
  if (
    higher > 0 &&
    lower > 0 &&
    Math.abs(higher - lower) / live <= style.closeMargin
  ) {
    return "close";
  }
  return null;
}

/** What the deck accepts: both calls while it plays, a cash-out once the run has a right call. */
export function legalActions(view: HighLowView): HighLowAction[] {
  if (view.status !== "playing") return [];
  return view.rungs.length > 0
    ? ["higher", "lower", "cash-out"]
    : ["higher", "lower"];
}

/** Cashes out on a `pot` turn; otherwise the likelier call, `higher` on a tie. */
export function createHighLowRulePlayer(style: HighLowStyle): HighLowPlayer {
  return {
    async decide(view) {
      const kind = decisive(view, style);
      const action: HighLowAction =
        kind === "pot"
          ? "cash-out"
          : view.lower > view.higher
            ? "lower"
            : "higher";
      return { action, reason: TURN_REASON[kind ?? "routine"], by: "rule" };
    },
  };
}
