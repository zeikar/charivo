// Starts tasks on the live game while the show is in a game's segment, and
// cancels the running one when the show leaves it. The segment's first task
// always starts, however late; each later one only while the game's fit for it
// is left of the segment, and nothing once the segment's time is up. When a
// later task is refused for that, the app tells Haru play is done. A pure
// step function: the hook feeds it the show and the task controller and
// carries out what it returns.
import type { DirectorSnapshot, ShowPlan } from "../../director";
import { isTerminalTaskState } from "../../game/a2a";
import type { GameViewFrame } from "../../game/protocol";
import type { GameTaskControllerState } from "./game-task-controller";
import { GAMES, gameOfPlan, gameOfSegment } from "./games";

/**
 * The wait after a board ends, and between Start attempts. The end line goes
 * out with the final move, and the game holds the next board's opening for
 * it; above the game outbox's spoken gap (11 s), so the next board's own
 * opening line is not held behind it.
 */
export const NEXT_BOARD_DELAY_MS = 17_000;

/**
 * How often the rest note is forced again while the game rests. The history
 * keeps the last 40 messages and each answered line adds two or one, 9 s
 * apart at the soonest, so no note is dropped in under 180 s; a minute keeps
 * it in the prompt for the rest of a segment.
 */
export const REST_NOTE_REFRESH_MS = 60_000;

export interface AutoplayState {
  wasActive: boolean;
  /** The last task seen ended, so its end is stamped once. */
  endedTaskId: string | null;
  lastEndAt: number | null;
  lastStartAt: number | null;
  /** The show left the segment while a task was live or a Start was pending. */
  cancelOwed: boolean;
  /** The task last seen live inside the segment, so an older one's end is not counted. */
  playedTaskId: string | null;
  /**
   * Tasks played in this segment visit that have ended, canceled ones
   * included; the next start's round is this count plus one.
   */
  endedInSegment: number;
}

export const INITIAL_AUTOPLAY_STATE: AutoplayState = {
  wasActive: false,
  endedTaskId: null,
  lastEndAt: null,
  lastStartAt: null,
  cancelOwed: false,
  playedTaskId: null,
  endedInSegment: 0,
};

/** What the game on the show's plan asks of autoplay; see `GameEntry`. */
export interface AutoplayRules {
  /** The game segment's length. */
  segmentMs: number;
  nextTaskFitMs: number | null;
  /** The view frames the game's tasks publish. */
  viewType: GameViewFrame["type"];
}

/** The rules of the game a show on `plan` runs; null on a plan with no game. */
export function autoplayRules(plan: ShowPlan): AutoplayRules | null {
  const id = gameOfPlan(plan);
  if (id === null) return null;
  const { segment, nextTaskFitMs, viewType } = GAMES[id];
  if (segment.kind === "ending") {
    throw new Error(`${id}'s segment is the ending, which has no length`);
  }
  return { segmentMs: segment.durationMs, nextTaskFitMs, viewType };
}

export interface AutoplayInput {
  /** The show is running inside a game's segment. */
  active: boolean;
  task: GameTaskControllerState;
  now: number;
  rules?: AutoplayRules | null;
  /** When the show's current segment started; null when unknown. */
  segmentStartedAt: number | null;
  /**
   * When the last task's final frame arrived, as the rest note's follower
   * read it; null when it did not. The next task's wait runs from that time
   * rather than from the poll's later sighting of the end; the fit is checked
   * when the start is sent.
   */
  endedAt?: number | null;
}

/**
 * `rest`: a later task is due and does not fit, so the hook writes the game's
 * rest note. It recurs on each step after; the link skips an identical one.
 */
export type AutoplayAction = "start" | "cancel" | "rest" | "none";

export type AutoplayStep =
  | {
      state: AutoplayState;
      action: "start";
      /** Which task of this segment visit the start is, from 1. */
      round: number;
    }
  | { state: AutoplayState; action: "cancel" | "rest" | "none" };

/** True while a running show is in either game's segment of `plan`. */
export function inBoardSegment(
  snapshot: DirectorSnapshot | null,
  plan: ShowPlan,
): boolean {
  return (
    snapshot?.status === "running" &&
    snapshot.segmentIndex !== null &&
    gameOfSegment(plan.segments[snapshot.segmentIndex]) !== null
  );
}

/**
 * Whether autoplay controls play: a running show is in a game's segment. The
 * panel's manual Start is off then, as it would bypass the fit and the round.
 */
export function autoplayControls(
  lifecycle: string,
  snapshot: DirectorSnapshot | null,
  plan: ShowPlan,
): boolean {
  return lifecycle === "running" && inBoardSegment(snapshot, plan);
}

/** When the delay since the last end and the last attempt has run out; null if neither happened. */
export function nextStartAt(state: AutoplayState): number | null {
  if (state.lastEndAt === null && state.lastStartAt === null) return null;
  return (
    Math.max(state.lastEndAt ?? -Infinity, state.lastStartAt ?? -Infinity) +
    NEXT_BOARD_DELAY_MS
  );
}

/**
 * Whether a task may start with `leftMs` of the segment left (null when
 * unknown), after `endedInSegment` tasks of this visit have ended.
 */
export function nextTaskFits(
  rules: AutoplayRules | null,
  endedInSegment: number,
  leftMs: number | null,
): boolean {
  if (leftMs !== null && leftMs <= 0) return false;
  if (rules === null || rules.nextTaskFitMs === null || endedInSegment === 0) {
    return true;
  }
  // With no start known the time left cannot be shown to fit.
  return leftMs !== null && leftMs >= rules.nextTaskFitMs;
}

export interface RestInput {
  /** The show is running inside a game's segment. */
  active: boolean;
  rules: AutoplayRules | null;
  segmentStartedAt: number | null;
  /** The latest view frame. */
  view: GameViewFrame | null;
  now: number;
  /** Autoplay has played a task in this visit, so it counts the one that ended. */
  tracked: boolean;
}

/**
 * Whether the game's rest note follows the game `state` that arrives now: in
 * the segment, the latest frame has ended, and the next task would not fit at
 * its earliest start. Only a frame of the show's game counts, and only for a
 * task autoplay played this visit, since it counts that one as ended. A state
 * behind an ended frame is a task's last, so the fit rule is asked with one
 * task ended.
 */
export function restAfterState({
  active,
  rules,
  segmentStartedAt,
  view,
  now,
  tracked,
}: RestInput): boolean {
  if (!active || !tracked || view === null || view.status === "playing") {
    return false;
  }
  if (rules === null || rules.nextTaskFitMs === null) return false;
  // Another game's finished frame is no task of the show's game, which
  // autoplay still starts.
  if (view.type !== rules.viewType) return false;
  const leftMs =
    segmentStartedAt === null
      ? null
      : segmentStartedAt + rules.segmentMs - (now + NEXT_BOARD_DELAY_MS);
  return !nextTaskFits(rules, 1, leftMs);
}

export function stepAutoplay(
  previous: AutoplayState,
  {
    active,
    task: controller,
    now,
    rules = null,
    segmentStartedAt,
    endedAt = null,
  }: AutoplayInput,
): AutoplayStep {
  const { task } = controller;
  const live = task !== null && !isTerminalTaskState(task.status.state);
  const state: AutoplayState = { ...previous, wasActive: active };
  if (active && !previous.wasActive) {
    state.endedInSegment = 0;
    state.playedTaskId = null;
  }
  if (active && live) state.playedTaskId = task.id;

  // A rejected Start ran no board; the attempt's own stamp spaces the retry.
  if (
    task !== null &&
    !live &&
    task.status.state !== "TASK_STATE_REJECTED" &&
    task.id !== state.endedTaskId
  ) {
    state.endedTaskId = task.id;
    // The 17 s wait runs from the final frame when the follower read it, not
    // from the poll's later sighting; a frame before the last start is an
    // earlier task's. The fit is still checked at the moment of the start.
    state.lastEndAt =
      endedAt !== null &&
      endedAt <= now &&
      endedAt >= (state.lastStartAt ?? -Infinity)
        ? endedAt
        : now;
    if (task.id === state.playedTaskId) state.endedInSegment += 1;
  }

  if (active) {
    state.cancelOwed = false;
  } else if (previous.wasActive && (live || controller.pending)) {
    state.cancelOwed = true;
  }

  // canCancel is false while a Start is pending, so the debt waits for it to
  // settle. Paid once: a refused or failed cancel is left to the
  // controller's notice and poll.
  if (state.cancelOwed) {
    if (controller.canCancel) {
      state.cancelOwed = false;
      return { state, action: "cancel" };
    }
    if (!controller.pending && !live) state.cancelOwed = false;
  }

  const due = nextStartAt(state);
  const leftMs =
    rules === null || segmentStartedAt === null
      ? null
      : segmentStartedAt + rules.segmentMs - now;
  if (active && controller.canStart && !live && (due === null || now >= due)) {
    // A task that ended counts; a rejected or failed Start ran none, so its
    // retry is the same round.
    if (nextTaskFits(rules, state.endedInSegment, leftMs)) {
      state.lastStartAt = now;
      return { state, action: "start", round: state.endedInSegment + 1 };
    }
    // Refused by the fit, not by the time being up for a first task or a
    // repeating game. No attempt is stamped, so nothing is retried.
    if (
      state.endedInSegment > 0 &&
      rules !== null &&
      rules.nextTaskFitMs !== null
    ) {
      return { state, action: "rest" };
    }
  }
  return { state, action: "none" };
}
