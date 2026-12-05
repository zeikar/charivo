// The match runner: plays one board from the opening click to a win, a boom
// or a cancel. Each turn it observes the board, analyzes it once, asks the
// player, checks the answer against the solver and applies it, then publishes
// through the outbox, which also holds all of its timing. Kind and risk come
// from the analysis here, never from the player. Routine play never waits for
// Haru's lines; the decisive moments do: a guess waits for the line she is
// speaking before it begins and for its announcement before the click, a big
// cascade for the line naming it, and the opening for the last board's end
// line. The outbox owns each wait, and with no show every one ends at once.

import { cellLabel, createBoard, DIFFICULTIES } from "./minesweeper/board.ts";
import type {
  BoardAction,
  BoardEvent,
  BoardObservation,
  Difficulty,
} from "./minesweeper/board.ts";
import { analyze } from "./minesweeper/solver.ts";
import type { Analysis } from "./minesweeper/solver.ts";
import type { Outbox } from "./outbox.ts";
import type { PlayStyle } from "./play-style.ts";
import { certainMove, createRulePlayer, guessCandidates } from "./player.ts";
import type {
  MinesweeperPlayer,
  Observation,
  PlayerDecision,
} from "./player.ts";
import type { GameBoardFrame } from "./protocol.ts";
import {
  BIG_CASCADE_CELLS,
  guessIntent,
  guessPendingDraft,
  rankMoments,
  stateText,
} from "./salience.ts";
import type { BoardState, MoveFacts, RecentMove } from "./salience.ts";

/** The player for one board, with its LLM usage so far. */
export interface MatchSeat {
  player: MinesweeperPlayer;
  usage(): { llmCalls: number; tokens: number };
}

export interface MatchResult {
  outcome: "won" | "lost";
  durationMs: number;
  guesses: number;
  llmCalls: number;
  playerTokens: number;
}

export interface MatchOptions {
  difficulty: Difficulty;
  seed: number;
  style: PlayStyle;
  seat: MatchSeat;
  outbox: Outbox;
  now: () => number;
  /** A one-line progress summary after every applied move. */
  onProgress: (line: string) => void;
  /** Called once, in the turn of the final move. */
  onEnd: (result: MatchResult) => void;
}

export interface Match {
  /** Plays the board; settles when it ends or is canceled. */
  start(): Promise<void>;
  /** Stops a board that has not ended; does nothing after the end. */
  cancel(): void;
}

export const CANCELED_STATE_TEXT =
  "Your board was canceled. No board is running.";

type Decision = PlayerDecision<BoardAction>;

const CELL_CHARS: Record<string, string> = {
  hidden: ".",
  flagged: "F",
  mine: "*",
};

function boardFrame(
  view: BoardObservation,
  status: GameBoardFrame["status"],
  pending?: { col: number; row: number },
): GameBoardFrame {
  // A won board hides only mines, so it shows them flagged, as the classic
  // game does.
  const chars =
    status === "won"
      ? { ...CELL_CHARS, hidden: CELL_CHARS.flagged }
      : CELL_CHARS;
  const frame: GameBoardFrame = {
    type: "board",
    rev: view.revision,
    cols: view.cols,
    rows: view.rows,
    mines: view.mines,
    cells: view.cells
      .map((cell) =>
        cell.state === "open" ? String(cell.number) : chars[cell.state],
      )
      .join(""),
    status,
  };
  if (pending) frame.pending = cellLabel(pending.col, pending.row);
  return frame;
}

const sameAction = (a: BoardAction, b: BoardAction) =>
  a.type === b.type && a.col === b.col && a.row === b.row;

export function createMatch(options: MatchOptions): Match {
  const { difficulty, seed, style, seat, outbox, now, onProgress, onEnd } =
    options;
  const { timing } = outbox;
  const board = createBoard({ ...DIFFICULTIES[difficulty], seed });
  const rule = createRulePlayer(style);
  const controller = new AbortController();
  const { signal } = controller;
  // Bumped when the run stops, so a continuation from before cannot act.
  let runToken = 0;
  let phase: "idle" | "running" | "over" = "idle";
  // False while the opening waits for the last board's end line: the screen
  // still shows that board, which a cancel must not replace.
  let moved = false;
  let startedAt = 0;
  let guesses = 0;
  const recent: RecentMove[] = [];

  const holdMs = Math.min(
    Math.max(style.hesitationMs, timing.guessHoldMinMs),
    timing.guessHoldMaxMs,
  );

  /** Whether a result awaited under `token` at `revision` may still act. */
  const live = (token: number, revision: number) =>
    token === runToken && !signal.aborted && board.view().revision === revision;

  function boardState(view: BoardObservation): BoardState {
    let open = 0;
    let flags = 0;
    for (const cell of view.cells) {
      if (cell.state === "open") open++;
      else if (cell.state === "flagged") flags++;
    }
    const safeTotal = view.cols * view.rows - view.mines;
    return {
      difficulty,
      status: view.status,
      safeTotal,
      safeLeft: safeTotal - open,
      minesLeft: view.mines - flags,
      guesses,
    };
  }

  function progressLine(state: BoardState): string {
    const status =
      state.status === "won"
        ? "Won"
        : state.status === "lost"
          ? "Lost"
          : "Playing";
    return `${status}: ${state.safeTotal - state.safeLeft} of ${state.safeTotal} safe cells open, ${state.guesses} ${state.guesses === 1 ? "guess" : "guesses"}`;
  }

  /**
   * Applies a checked action and publishes it; returns the board's events and
   * the id of the gated line the outbox sent for them, or null.
   */
  function play(
    action: BoardAction,
    move: MoveFacts,
  ): { events: readonly BoardEvent[]; id: string | null } {
    const result = board.apply(action);
    // Every action reaching here was checked against the analysis.
    if (!result.ok)
      throw new Error(`match applied an illegal move: ${result.reason}`);
    moved = true;
    if (move.kind === "guess") guesses++;
    recent.push({ action, kind: move.kind });
    const view = board.view();
    const state = boardState(view);
    // Board, then state, then the line, so a line never starts against the
    // previous move's context.
    outbox.board(
      boardFrame(view, view.status === "ready" ? "playing" : view.status),
    );
    outbox.state(stateText(state, recent));
    const id = outbox.offer(
      rankMoments({ events: result.events, move, board: state }),
    );
    onProgress(progressLine(state));
    if (view.status === "won" || view.status === "lost") {
      phase = "over";
      runToken++;
      const usage = seat.usage();
      onEnd({
        outcome: view.status,
        durationMs: now() - startedAt,
        guesses,
        llmCalls: usage.llmCalls,
        playerTokens: usage.tokens,
      });
    }
    return { events: result.events, id };
  }

  /** Whether `action` is a legal answer for this turn. */
  function acceptable(
    action: BoardAction,
    obs: Observation<BoardObservation>,
    certain: BoardAction | null,
  ): boolean {
    if (certain) return sameAction(action, certain);
    const { cols, rows } = obs.view;
    return (
      action.type === "reveal" &&
      Number.isInteger(action.col) &&
      Number.isInteger(action.row) &&
      action.col >= 0 &&
      action.col < cols &&
      action.row >= 0 &&
      action.row < rows &&
      // A proven mine is in `risk` too (at 1); it is never a legal guess.
      (obs.analysis.risk.get(action.row * cols + action.col) ?? 1) < 1
    );
  }

  /** The player's decision, or the rule pick when it throws or answers wrong; null once stale. */
  async function decide(
    token: number,
    obs: Observation<BoardObservation>,
    certain: BoardAction | null,
    deadlineAt: number,
  ): Promise<Decision | null> {
    let decision: Decision | null = null;
    let why: string;
    try {
      decision = await seat.player.decide(obs, { signal, deadlineAt });
      why = certain ? "not the certain move" : "illegal action";
    } catch {
      // The error is never read: an LLM player's may carry provider text.
      why = "player threw";
    }
    if (!live(token, obs.revision)) return null;
    if (decision && acceptable(decision.action, obs, certain)) return decision;
    console.warn(`Player decision replaced by the rule pick: ${why}`);
    const pick = await rule.decide(obs, { signal, deadlineAt });
    if (!live(token, obs.revision)) return null;
    return { ...pick, by: "fallback" };
  }

  function facts(
    kind: MoveFacts["kind"],
    decision: Decision,
    analysis: Analysis,
    view: BoardObservation,
  ): MoveFacts {
    const { col, row } = decision.action;
    const move: MoveFacts = {
      kind,
      risk: analysis.risk.get(row * view.cols + col) ?? 0,
      by: decision.by,
      reason: decision.reason,
      exact: analysis.exact,
    };
    if (kind === "guess") {
      const passed = guessCandidates(analysis, view, style.riskMargin).find(
        (c) => c.col !== col || c.row !== row,
      );
      if (passed) move.alternative = { col: passed.col, row: passed.row };
    }
    return move;
  }

  async function run(token: number): Promise<void> {
    // The last board's end line outlives it, so she finishes it before this
    // board opens. Awaited only when pending: with none, the opening is applied
    // in the turn of start().
    if (outbox.endPending()) {
      await outbox.ended(signal);
      if (token !== runToken || signal.aborted) return;
    }
    const { cols, rows } = DIFFICULTIES[difficulty];
    const opening: BoardAction =
      style.opening === "corner"
        ? { type: "reveal", col: 0, row: 0 }
        : {
            type: "reveal",
            col: Math.floor(cols / 2),
            row: Math.floor(rows / 2),
          };
    let { events, id } = play(opening, {
      kind: "opening",
      risk: 0,
      by: "rule",
      reason: `${style.opening} opening`,
      exact: true,
    });

    while (token === runToken) {
      const big = events.some(
        (e) => e.type === "opened" && e.cascade >= BIG_CASCADE_CELLS,
      );
      let revision = board.view().revision;
      if (big) await outbox.settled(id, signal);
      await outbox.wait(
        timing.moveCadenceMs + (big ? timing.cascadePauseMs : 0),
        signal,
      );
      if (!live(token, revision)) return;

      const view = board.view();
      revision = view.revision;
      const analysis = analyze(view, { depth: style.skill });
      const obs: Observation<BoardObservation> = {
        view,
        analysis,
        revision,
      };
      const certain = certainMove(analysis, view, style);

      if (certain) {
        const decision = await decide(
          token,
          obs,
          certain,
          now() + timing.moveCadenceMs,
        );
        if (decision === null) return;
        ({ events, id } = play(
          decision.action,
          facts("certain", decision, analysis, view),
        ));
        continue;
      }

      // No certain move at this skill: a forced guess. Its announcement is
      // high and would cut the line she is speaking, so the turn waits for
      // that line first. A line that starts after this point is not waited
      // for: the announcement overtakes it like any high game line. Then the
      // face reacts, the pending cell and the announcement go out once the
      // decision is in, and the reveal waits out the hold and the announcement.
      await outbox.quiet(signal);
      if (!live(token, revision)) return;
      const guessStart = now();
      outbox.reflex(guessPendingDraft());
      const decision = await decide(token, obs, null, guessStart + holdMs);
      if (decision === null) return;
      const decidedAt = now();
      const move = facts("guess", decision, analysis, view);
      outbox.board(boardFrame(view, "playing", decision.action));
      const intent = outbox.offer([guessIntent(decision.action, move)]);
      const revealAt = Math.max(
        guessStart + holdMs,
        decidedAt + timing.pendingMinShowMs,
      );
      await outbox.wait(revealAt - now(), signal);
      await outbox.settled(intent, signal);
      if (!live(token, revision)) return;
      ({ events, id } = play(decision.action, move));
    }
  }

  return {
    async start() {
      if (phase !== "idle") return;
      phase = "running";
      startedAt = now();
      try {
        await run(runToken);
      } catch (error) {
        // An abort rejects the pending wait; that is the cancel, not a fault.
        if (!signal.aborted) throw error;
      }
    },

    cancel() {
      if (phase === "over") return;
      phase = "over";
      runToken++;
      controller.abort();
      outbox.reset();
      if (!moved) return;
      outbox.board(boardFrame(board.view(), "canceled"));
      outbox.state(CANCELED_STATE_TEXT);
    },
  };
}
