// Starts tasks on the live game while the show is in a game's segment, and
// cancels the running one when the show leaves it. A pure step function:
// the hook feeds it the show and the task controller and carries out what it
// returns.
import type { DirectorSnapshot, ShowPlan } from "../../director";
import { isTerminalTaskState } from "../../game/a2a";
import type { GameTaskControllerState } from "./game-task-controller";
import { GAMES, gameOfPlan, gameOfSegment } from "./games";

/**
 * The wait after a board ends, and between Start attempts. The end line goes
 * out with the final move, and the game holds the next board's opening for
 * it; above the game outbox's spoken gap (11 s), so the next board's own
 * opening line is not held behind it.
 */
export const NEXT_BOARD_DELAY_MS = 17_000;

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
  /** A task played in this segment visit has ended; a one-task game starts no more. */
  endedInSegment: boolean;
}

export const INITIAL_AUTOPLAY_STATE: AutoplayState = {
  wasActive: false,
  endedTaskId: null,
  lastEndAt: null,
  lastStartAt: null,
  cancelOwed: false,
  playedTaskId: null,
  endedInSegment: false,
};

/** What the game on the show's plan asks of autoplay; see `GameEntry`. */
export interface AutoplayRules {
  oneTaskPerSegment: boolean;
}

/** The rules of the game a show on `plan` runs; null on a plan with no game. */
export function autoplayRules(plan: ShowPlan): AutoplayRules | null {
  const id = gameOfPlan(plan);
  return id === null
    ? null
    : { oneTaskPerSegment: GAMES[id].oneTaskPerSegment };
}

export interface AutoplayInput {
  /** The show is running inside a game's segment. */
  active: boolean;
  task: GameTaskControllerState;
  now: number;
  rules?: AutoplayRules | null;
}

export type AutoplayAction = "start" | "cancel" | "none";

export interface AutoplayStep {
  state: AutoplayState;
  action: AutoplayAction;
}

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

/** When the delay since the last end and the last attempt has run out; null if neither happened. */
export function nextStartAt(state: AutoplayState): number | null {
  if (state.lastEndAt === null && state.lastStartAt === null) return null;
  return (
    Math.max(state.lastEndAt ?? -Infinity, state.lastStartAt ?? -Infinity) +
    NEXT_BOARD_DELAY_MS
  );
}

export function stepAutoplay(
  previous: AutoplayState,
  { active, task: controller, now, rules = null }: AutoplayInput,
): AutoplayStep {
  const { task } = controller;
  const live = task !== null && !isTerminalTaskState(task.status.state);
  const state: AutoplayState = { ...previous, wasActive: active };
  if (active && !previous.wasActive) state.endedInSegment = false;
  if (active && live) state.playedTaskId = task.id;

  // A rejected Start ran no board; the attempt's own stamp spaces the retry.
  if (
    task !== null &&
    !live &&
    task.status.state !== "TASK_STATE_REJECTED" &&
    task.id !== state.endedTaskId
  ) {
    state.endedTaskId = task.id;
    state.lastEndAt = now;
    if (task.id === state.playedTaskId) state.endedInSegment = true;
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
  // A deck that ended counts; a rejected or failed Start ran none and retries.
  const spent = rules?.oneTaskPerSegment === true && state.endedInSegment;
  if (
    active &&
    controller.canStart &&
    !live &&
    !spent &&
    (due === null || now >= due)
  ) {
    state.lastStartAt = now;
    return { state, action: "start" };
  }
  return { state, action: "none" };
}
