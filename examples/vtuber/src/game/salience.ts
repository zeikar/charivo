// Salience: which moments of a move are worth a line, ranked by score and
// worded in the second person ("you" is Haru's own hands on the board). Pure:
// no clock and no ids; the outbox stamps, paces and sends the drafts.

import { cellLabel } from "./minesweeper/board.ts";
import type {
  BoardAction,
  BoardEvent,
  BoardStatus,
  CellPos,
  Difficulty,
} from "./minesweeper/board.ts";
import type { PlayerDecision } from "./player.ts";
import { GAME_MAX_TEXT_LENGTH } from "./protocol.ts";
import type { GameNotifyMessage } from "./protocol.ts";

/**
 * Above the Director's line interval and failure backoff, so admission never
 * refuses a spoken result. A result can still go stale in the queue behind a
 * long line it may not cut, such as an answer to a viewer.
 */
export const SPOKEN_TTL_MS = 20_000;
/**
 * The TTL of a line the game waits for. Below the 12 s the game waits for the
 * show to start it, so a gated line starts in time or is never spoken.
 */
export const GATED_TTL_MS = 10_000;
export const BIG_CASCADE_CELLS = 15;
/** The near win fires when a move leaves this many safe cells or fewer. */
export const NEAR_WIN_SAFE_CELLS = 3;
export const GUESS_PENDING_TTL_MS = 3_000;
/** How many recent moves `stateText` lists. */
export const STATE_LAST_MOVES = 3;

/** A notify before the outbox gives it an `id` and `sentAt`. */
export type NotifyDraft = Omit<GameNotifyMessage, "type" | "id" | "sentAt">;

export interface SalienceCandidate {
  score: number;
  /** Set on a line the game waits for: before its next move, or after a board's end. */
  gate?: "move" | "end";
  draft: NotifyDraft;
}

export type MoveKind = "opening" | "certain" | "guess";

/** Derived by the match from the analysis, never reported by the player. */
export interface MoveFacts {
  kind: MoveKind;
  /** The chosen cell's mine probability before the move, 0 to 1. */
  risk: number;
  /** For a guess: the best other candidate passed over, when there was one. */
  alternative?: CellPos;
  by: PlayerDecision<BoardAction>["by"];
  /** The decision's clause with no subject. */
  reason: string;
  /** Whether `risk` came from an exact analysis. */
  exact: boolean;
}

/** The board after the move. */
export interface BoardState {
  difficulty: Difficulty;
  status: BoardStatus;
  safeTotal: number;
  /** Safe cells still unopened. */
  safeLeft: number;
  /** Mines minus flags, as the counter shows it. */
  minesLeft: number;
  /** Guesses made on this board, this move included. */
  guesses: number;
}

export interface Moment {
  /** What `apply` returned for the move. */
  events: readonly BoardEvent[];
  move: MoveFacts;
  board: BoardState;
}

export interface RecentMove {
  action: BoardAction;
  kind: MoveKind;
}

// Boom > win > survived guess (60-80) > near win > cascade (30-39.9) > start.
const SCORE_BOOM = 100;
const SCORE_WIN = 90;
const SCORE_GUESS = 60;
const SCORE_GUESS_PER_RISK = 20;
const SCORE_NEAR_WIN = 50;
const SCORE_CASCADE = 30;
const SCORE_START = 10;

const NUMBER_WORDS = [
  "",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];

const codePoints = (text: string) => [...text].length;
const label = (cell: CellPos) => cellLabel(cell.col, cell.row);
const plural = (n: number, one: string, many: string) =>
  `${n === 1 ? "one" : n} ${n === 1 ? one : many}`;
const guessWords = (n: number) =>
  n === 0 ? "no guesses" : plural(n, "guess", "guesses");

function oddsPhrase(risk: number): string {
  if (risk > 0.55) return "with a mine more likely than not";
  if (risk >= 0.45) return "on a coin flip";
  if (risk < 0.1) return "with under a one in ten chance of a mine";
  return `with about a one in ${NUMBER_WORDS[Math.round(1 / risk)]} chance of a mine`;
}

/** "D4 over E4 on a coin flip (reason)": odds only when exact, the reason only when an LLM chose. */
function guessPart(cell: CellPos, move: MoveFacts, withReason: boolean) {
  let text = label(cell);
  if (move.alternative) text += ` over ${label(move.alternative)}`;
  if (move.exact) text += ` ${oddsPhrase(move.risk)}`;
  if (withReason && move.by === "llm") text += ` (${move.reason})`;
  return text;
}

// An over-long text is rejected on the wire, not truncated, so a text over
// the cap is recomposed without its reason clause rather than lost.
function guarded(compose: (withReason: boolean) => string): string {
  const full = compose(true);
  return codePoints(full) <= GAME_MAX_TEXT_LENGTH ? full : compose(false);
}

function spoken(
  score: number,
  urgency: NotifyDraft["urgency"],
  text: string,
  affectHint?: string,
): SalienceCandidate {
  const draft: NotifyDraft = { urgency, ttlMs: SPOKEN_TTL_MS, text };
  if (affectHint !== undefined) draft.affectHint = affectHint;
  return { score, draft };
}

/**
 * A line the game waits for: `high`, so it cuts idle filler, and expired
 * before the game stops waiting for the show to start it.
 */
function gated(
  candidate: SalienceCandidate,
  gate: "move" | "end",
): SalienceCandidate {
  return {
    ...candidate,
    gate,
    draft: { ...candidate.draft, urgency: "high", ttlMs: GATED_TTL_MS },
  };
}

/** The line that announces a guess before its click. It states no outcome. */
export function guessIntent(cell: CellPos, move: MoveFacts): SalienceCandidate {
  const text = guarded(
    (withReason) =>
      `You see no safe cell and will take ${guessPart(cell, move, withReason)}.`,
  );
  return {
    score: SCORE_GUESS,
    gate: "move",
    draft: {
      urgency: "high",
      ttlMs: GATED_TTL_MS,
      text,
      affectHint: "nervous",
    },
  };
}

/** The candidate lines for one applied move, best first. Certain reveals and flags alone yield none. */
export function rankMoments({
  events,
  move,
  board,
}: Moment): SalienceCandidate[] {
  const out: SalienceCandidate[] = [];
  const opened = events.find(
    (e): e is Extract<BoardEvent, { type: "opened" }> => e.type === "opened",
  );

  for (const event of events) {
    if (event.type === "boom") {
      // The boom and the win name the board as over, so they still read right
      // when spoken after the next board's state has arrived. "Saw no safe
      // cell", never "had": a lower skill may have missed a provable one.
      const text = guarded((withReason) =>
        move.kind === "guess"
          ? `That board is over: you saw no safe cell, took ${guessPart(event, move, withReason)}, and hit a mine.`
          : `That board is over: you opened ${label(event)} and hit a mine.`,
      );
      out.push(gated(spoken(SCORE_BOOM, "high", text, "sad"), "end"));
    } else if (event.type === "won") {
      const text = guarded((withReason) => {
        const base = `That board is over: you won your ${board.difficulty} board with ${guessWords(board.guesses)}`;
        return move.kind === "guess" && opened
          ? `${base}, ending on ${guessPart(opened, move, withReason)}.`
          : `${base}.`;
      });
      // Urgent like the boom: the board is over, so it cuts her talk about the
      // board, which would otherwise announce the win before this line does.
      out.push(gated(spoken(SCORE_WIN, "high", text, "happy"), "end"));
    } else if (event.type === "opened") {
      // Fires on the one move that crosses the threshold; safe cells only
      // ever go down, so it fires at most once a board.
      const before = board.safeLeft + event.cascade;
      const nearWin =
        board.safeLeft >= 1 &&
        board.safeLeft <= NEAR_WIN_SAFE_CELLS &&
        before > NEAR_WIN_SAFE_CELLS;
      const left = `only ${plural(board.safeLeft, "safe cell", "safe cells")} left`;
      const bigCascade = event.cascade >= BIG_CASCADE_CELLS;
      // A big cascade that also crosses the threshold is one line, so the game
      // waits on a single announcement rather than two.
      const merged = nearWin && bigCascade && move.kind !== "guess";
      // The game waits for the line naming a big cascade before its next
      // move; a move that ended the board waits on the end line instead.
      const naming = (candidate: SalienceCandidate) =>
        bigCascade && board.status === "playing"
          ? gated(candidate, "move")
          : candidate;

      if (move.kind === "opening") {
        const start = `You started a new ${board.difficulty} board at ${label(event)}, opening ${plural(event.cascade, "cell", "cells")}`;
        out.push(
          naming(
            spoken(
              SCORE_START,
              "low",
              merged
                ? `${start}, and you are close to winning: ${left}.`
                : `${start}.`,
            ),
          ),
        );
      } else if (move.kind === "guess") {
        // One self-contained line per guess, so its cascade is told here.
        const cascade = bigCascade
          ? `, and it opened ${event.cascade} cells`
          : "";
        // "Saw", never "had", as for the boom above.
        const text = guarded(
          (withReason) =>
            `You saw no safe cell and took ${guessPart(event, move, withReason)}: safe${cascade}.`,
        );
        out.push(
          naming(
            spoken(
              SCORE_GUESS + SCORE_GUESS_PER_RISK * move.risk,
              "normal",
              text,
              "relieved",
            ),
          ),
        );
      } else if (bigCascade) {
        const cleared = `You opened ${label(event)} and it cleared ${event.cascade} cells at once`;
        out.push(
          naming(
            spoken(
              SCORE_CASCADE + Math.min(event.cascade, 99) / 10,
              "low",
              merged
                ? `${cleared}, and you are close to winning: ${left}.`
                : `${cleared}.`,
              "happy",
            ),
          ),
        );
      }
      if (nearWin && !merged) {
        out.push(
          spoken(
            SCORE_NEAR_WIN,
            "normal",
            `You are close to winning: ${left} on this board.`,
          ),
        );
      }
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

/** The face-only reflex sent when a guess begins; it is never spoken. */
export function guessPendingDraft(): NotifyDraft {
  return {
    urgency: "normal",
    ttlMs: GUESS_PENDING_TTL_MS,
    text: "You see no safe cell and must guess.",
    affectHint: "nervous",
    speak: false,
  };
}

function moveWords({ action, kind }: RecentMove): string {
  const cell = cellLabel(action.col, action.row);
  if (action.type === "flag") return `flagged ${cell}`;
  return kind === "guess" ? `guessed ${cell}` : `opened ${cell}`;
}

/** The one `state` context line, at most `GAME_MAX_TEXT_LENGTH` code points. */
export function stateText(
  board: BoardState,
  lastMoves: readonly RecentMove[],
): string {
  const cleared = Math.floor(
    (100 * (board.safeTotal - board.safeLeft)) / board.safeTotal,
  );
  const guesses = guessWords(board.guesses);
  let head: string;
  if (board.status === "won") {
    head = `You won your ${board.difficulty} board with ${guesses}.`;
  } else if (board.status === "lost") {
    head = `You lost your ${board.difficulty} board to a mine at ${cleared}% cleared, with ${guesses}.`;
  } else {
    head = `You are playing your ${board.difficulty} board: ${cleared}% cleared, ${plural(board.minesLeft, "mine", "mines")} left, ${guesses} so far.`;
  }
  // Labels are at most three characters and the line has no free text, so it
  // stays well under the cap; the bounds test pins the longest case.
  const moves = lastMoves.slice(-STATE_LAST_MOVES);
  return moves.length === 0
    ? head
    : `${head} Your last moves: ${moves.map(moveWords).join(", ")}.`;
}
