// The Player Brain: what chooses the next move. Players swap behind one
// interface; kind and risk are derived by the match from the analysis, so a
// decision carries neither.

import type { BoardAction, BoardObservation } from "./minesweeper/board.ts";
import type { Analysis } from "./minesweeper/solver.ts";
import type { PlayStyle } from "./play-style.ts";

export interface Observation<V> {
  view: V;
  /** Computed once per board revision by the match, at the style's skill. */
  analysis: Analysis;
  revision: number;
}

export interface PlayerDecision<A> {
  action: A;
  /** A short clause with no subject, e.g. "lowest risk left". */
  reason: string;
  by: "rule" | "llm" | "fallback";
}

export interface DecideOptions {
  signal: AbortSignal;
  /** Epoch milliseconds by which the decision is wanted. */
  deadlineAt: number;
}

/** `O` is the whole observation a game hands its player, so a game can add fields. */
export interface PlayerBrain<O, A> {
  decide(obs: O, options: DecideOptions): Promise<PlayerDecision<A>>;
}

export type MinesweeperPlayer = PlayerBrain<
  Observation<BoardObservation>,
  BoardAction
>;

/** At most this many guess candidates are offered to an LLM. */
export const MAX_GUESS_CANDIDATES = 4;

// Probabilities that are equal in theory can differ in the last bits after the
// solver's floating-point sums, so the margin check allows for that.
const RISK_EPSILON = 1e-9;

export interface GuessCandidate {
  col: number;
  row: number;
  /** Mine probability, 0 to 1. */
  risk: number;
}

/**
 * The near-tied guesses: hidden cells that are not proven mines, within
 * `riskMargin` of the lowest remaining risk, lowest first, ties in label
 * order (column, then row), at most `MAX_GUESS_CANDIDATES`.
 */
export function guessCandidates(
  analysis: Analysis,
  view: BoardObservation,
  riskMargin: number,
): GuessCandidate[] {
  const mines = new Set(analysis.mines);
  const open: GuessCandidate[] = [];
  for (const [index, risk] of analysis.risk) {
    if (mines.has(index)) continue;
    open.push({
      col: index % view.cols,
      row: Math.floor(index / view.cols),
      risk,
    });
  }
  if (open.length === 0) return [];
  const lowest = Math.min(...open.map((c) => c.risk));
  return open
    .filter((c) => c.risk <= lowest + riskMargin + RISK_EPSILON)
    .sort((a, b) => a.risk - b.risk || a.col - b.col || a.row - b.row)
    .slice(0, MAX_GUESS_CANDIDATES);
}

/**
 * The one definition of a certain move: reveal a proven safe cell, else flag a
 * proven mine that is not flagged yet when the style flags mines. A proven
 * mine with flags off is not a move.
 */
export function certainMove(
  analysis: Analysis,
  view: BoardObservation,
  style: PlayStyle,
): BoardAction | null {
  const at = (index: number) => ({
    col: index % view.cols,
    row: Math.floor(index / view.cols),
  });
  if (analysis.safe.length > 0) {
    return { type: "reveal", ...at(analysis.safe[0]) };
  }
  if (style.flagMines) {
    // `mines` also lists proven mines already flagged; flagging one again
    // would toggle the flag off.
    const unflagged = analysis.mines.find(
      (index) => view.cells[index].state === "hidden",
    );
    if (unflagged !== undefined) return { type: "flag", ...at(unflagged) };
  }
  return null;
}

/** The certain move when there is one, else the lowest-risk guess. */
export function createRulePlayer(style: PlayStyle): MinesweeperPlayer {
  return {
    async decide({ view, analysis }) {
      const certain = certainMove(analysis, view, style);
      if (certain) {
        return {
          action: certain,
          reason: certain.type === "flag" ? "proven mine" : "proven safe",
          by: "rule",
        };
      }
      const [best] = guessCandidates(analysis, view, style.riskMargin);
      if (!best) throw new Error("no hidden cell left to reveal");
      return {
        action: { type: "reveal", col: best.col, row: best.row },
        reason: "lowest risk left",
        by: "rule",
      };
    },
  };
}

/** Asks `llm` only when `shouldUseLlm` says the turn is a real choice, else `rule`. */
export function createHybridPlayer<O, A>(options: {
  rule: PlayerBrain<O, A>;
  llm: PlayerBrain<O, A>;
  shouldUseLlm: (obs: O) => boolean;
}): PlayerBrain<O, A> {
  const { rule, llm, shouldUseLlm } = options;
  return {
    decide(obs, decideOptions) {
      return (shouldUseLlm(obs) ? llm : rule).decide(obs, decideOptions);
    },
  };
}

/** The default `shouldUseLlm`: no certain move, and two or more guesses within the margin. */
export function defaultShouldUseLlm(
  style: PlayStyle,
): (obs: Observation<BoardObservation>) => boolean {
  return ({ view, analysis }) =>
    certainMove(analysis, view, style) === null &&
    guessCandidates(analysis, view, style.riskMargin).length >= 2;
}
