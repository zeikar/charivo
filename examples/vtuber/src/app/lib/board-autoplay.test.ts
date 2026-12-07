import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DirectorSnapshot } from "../../director";
import {
  A2A_TASK_NOT_CANCELABLE,
  type A2ATask,
  type A2ATaskState,
  type AgentCard,
} from "../../game/a2a";
import { DEFAULT_OUTBOX_TIMING } from "../../game/outbox";
import type { GameBoardFrame, GameHiLoFrame } from "../../game/protocol";
import { HARU_PLAY_STYLE } from "./character";
import { GAMES } from "./games";
import {
  INITIAL_AUTOPLAY_STATE,
  NEXT_BOARD_DELAY_MS,
  inBoardSegment,
  nextStartAt,
  restAfterState,
  stepAutoplay,
  autoplayRules,
  type AutoplayAction,
  type AutoplayRules,
  type AutoplayState,
} from "./board-autoplay";
import {
  GameTaskError,
  type GameStartRequest,
  type GameTaskClient,
} from "./game-task-client";
import {
  createGameTaskController,
  type GameTaskController,
  type GameTaskControllerState,
} from "./game-task-controller";
import {
  DEFAULT_SHOW_PLAN,
  HIGH_LOW_SHOW_PLAN,
  MINESWEEPER_SHOW_PLAN,
} from "./show-plan";

function task(id: string, state: A2ATaskState): A2ATask {
  return { id, contextId: id, status: { state } };
}

function controllerState(
  overrides: Partial<GameTaskControllerState> = {},
): GameTaskControllerState {
  return {
    agentName: "Minesweeper",
    task: null,
    pending: false,
    canStart: true,
    canCancel: false,
    notice: null,
    ...overrides,
  };
}

const PENDING = controllerState({ pending: true, canStart: false });
const working = (id: string) =>
  controllerState({ task: task(id, "TASK_STATE_WORKING"), canCancel: true });
const ended = (id: string, state: A2ATaskState) =>
  controllerState({ task: task(id, state) });

/** Steps the pure function and records each action, with a start's round. */
function stepper() {
  let state: AutoplayState = INITIAL_AUTOPLAY_STATE;
  const actions: { at: number; action: AutoplayAction; round?: number }[] = [];
  return {
    actions,
    state: () => state,
    /** The round of each start, in order. */
    rounds: () =>
      actions.flatMap(({ round }) => (round === undefined ? [] : [round])),
    step(
      active: boolean,
      controller: GameTaskControllerState,
      now: number,
      rules?: AutoplayRules | null,
      segmentStartedAt: number | null = null,
      endedAt: number | null = null,
    ) {
      const result = stepAutoplay(state, {
        active,
        task: controller,
        now,
        rules,
        segmentStartedAt,
        endedAt,
      });
      state = result.state;
      if (result.action === "start") {
        actions.push({ at: now, action: "start", round: result.round });
      } else if (result.action !== "none") {
        actions.push({ at: now, action: result.action });
      }
      return result.action;
    },
  };
}

describe("stepAutoplay", () => {
  it("starts the first board as the segment begins", () => {
    const s = stepper();
    expect(s.step(false, controllerState(), 0)).toBe("none");
    expect(s.step(false, controllerState(), 30_000)).toBe("none");
    expect(s.step(true, controllerState(), 60_000)).toBe("start");
    expect(s.step(true, PENDING, 60_000)).toBe("none");
  });

  it.each(["TASK_STATE_COMPLETED", "TASK_STATE_CANCELED"] as const)(
    "starts the next board 17 s after a task ends %s",
    (endState) => {
      const s = stepper();
      expect(s.step(true, controllerState(), 0)).toBe("start");
      s.step(true, PENDING, 0);
      s.step(true, working("t1"), 200);
      expect(s.step(true, ended("t1", endState), 40_000)).toBe("none");
      expect(s.step(true, ended("t1", endState), 56_999)).toBe("none");
      expect(nextStartAt(s.state())).toBe(57_000);
      expect(s.step(true, ended("t1", endState), 57_000)).toBe("start");
    },
  );

  it("waits the delay since the last start even when the task ended sooner", () => {
    const s = stepper();
    s.step(true, controllerState(), 0);
    s.step(true, ended("t1", "TASK_STATE_COMPLETED"), 1_000);
    expect(
      s.step(true, ended("t1", "TASK_STATE_COMPLETED"), NEXT_BOARD_DELAY_MS),
    ).toBe("none");
    expect(
      s.step(
        true,
        ended("t1", "TASK_STATE_COMPLETED"),
        1_000 + NEXT_BOARD_DELAY_MS,
      ),
    ).toBe("start");
  });

  it("starts nothing while a task is live, a request is pending, or the game is away", () => {
    const s = stepper();
    // A board started by hand before the segment.
    expect(s.step(true, working("hand"), 0)).toBe("none");
    expect(s.step(true, working("hand"), 100_000)).toBe("none");
    // canStart holds beside a live task; the step still waits.
    expect(s.step(true, { ...working("hand"), canStart: true }, 200_000)).toBe(
      "none",
    );
    expect(s.step(true, PENDING, 300_000)).toBe("none");
    const disconnected = controllerState({ agentName: null, canStart: false });
    expect(s.step(true, disconnected, 400_000)).toBe("none");
    expect(s.actions).toEqual([]);
  });

  it("makes one attempt per delay after a rejection", () => {
    const s = stepper();
    const rejected = ended("r1", "TASK_STATE_REJECTED");
    expect(s.step(true, controllerState(), 0)).toBe("start");
    s.step(true, PENDING, 0);
    for (let now = 100; now < NEXT_BOARD_DELAY_MS; now += 500) {
      expect(s.step(true, rejected, now)).toBe("none");
    }
    expect(s.step(true, rejected, NEXT_BOARD_DELAY_MS)).toBe("start");
    for (
      let now = NEXT_BOARD_DELAY_MS + 100;
      now < 2 * NEXT_BOARD_DELAY_MS;
      now += 500
    ) {
      expect(s.step(true, rejected, now)).toBe("none");
    }
    expect(s.actions.map(({ at }) => at)).toEqual([0, NEXT_BOARD_DELAY_MS]);
  });

  it("cancels the live board once when the show leaves the segment", () => {
    const s = stepper();
    s.step(true, controllerState(), 0);
    s.step(true, working("t1"), 100);
    expect(s.step(false, working("t1"), 5_000)).toBe("cancel");
    // The cancel is in flight, then refused; nothing re-arms it.
    expect(
      s.step(
        false,
        controllerState({ ...working("t1"), pending: true, canCancel: false }),
        5_000,
      ),
    ).toBe("none");
    expect(s.step(false, working("t1"), 5_100)).toBe("none");
    expect(s.step(false, working("t1"), 60_000)).toBe("none");
    expect(s.actions.map(({ action }) => action)).toEqual(["start", "cancel"]);
  });

  it("owes no cancel when the segment ends with no task live", () => {
    const s = stepper();
    s.step(true, controllerState(), 0);
    s.step(true, ended("t1", "TASK_STATE_COMPLETED"), 30_000);
    expect(s.step(false, ended("t1", "TASK_STATE_COMPLETED"), 31_000)).toBe(
      "none",
    );
    expect(s.state().cancelOwed).toBe(false);
  });

  it("never cancels a board started by hand while no show ran", () => {
    const s = stepper();
    s.step(false, PENDING, 0);
    for (let now = 100; now < 120_000; now += 1_000) {
      expect(s.step(false, working("hand"), now)).toBe("none");
    }
    s.step(false, ended("hand", "TASK_STATE_COMPLETED"), 120_000);
    expect(s.actions).toEqual([]);
  });

  it("waits above the game outbox's spoken gap", () => {
    expect(NEXT_BOARD_DELAY_MS).toBeGreaterThan(
      DEFAULT_OUTBOX_TIMING.spokenGapMs,
    );
  });
});

describe("stepAutoplay with a fit for the next task", () => {
  it("reads the rules from the game: High-Low's fit, Minesweeper's none, none by default", () => {
    expect(autoplayRules(HIGH_LOW_SHOW_PLAN)).toEqual({
      segmentMs: 540_000,
      nextTaskFitMs: GAMES["high-low"].nextTaskFitMs,
      viewType: "hilo",
    });
    expect(autoplayRules(MINESWEEPER_SHOW_PLAN)).toEqual({
      segmentMs: 540_000,
      nextTaskFitMs: null,
      viewType: "board",
    });
    expect(autoplayRules(DEFAULT_SHOW_PLAN)).toBeNull();
  });

  // Own values, so the behaviour holds whatever fit the game is given.
  const FIT = 200_000;
  const rules: AutoplayRules = {
    segmentMs: 540_000,
    nextTaskFitMs: FIT,
    viewType: "hilo",
  };
  const boards: AutoplayRules = {
    segmentMs: 540_000,
    nextTaskFitMs: null,
    viewType: "board",
  };
  const START = 1_000_000;
  const END = START + 540_000;
  const done = (id: string) => ended(id, "TASK_STATE_COMPLETED");

  /** Plays the segment's first task from its start until it ends at `endAt`. */
  function playFirst(
    s: ReturnType<typeof stepper>,
    id: string,
    endAt: number,
    with_: AutoplayRules = rules,
    frameAt: number | null = null,
  ) {
    expect(s.step(true, controllerState(), START, with_, START)).toBe("start");
    s.step(true, PENDING, START, with_, START);
    s.step(true, working(id), START + 100, with_, START);
    expect(s.step(true, done(id), endAt, with_, START, frameAt)).toBe("none");
  }

  it("starts the first deck however late the game is ready, with less than the fit left too", () => {
    const s = stepper();
    const away = controllerState({ canStart: false });
    expect(s.step(true, away, START, rules, START)).toBe("none");
    expect(s.step(true, away, END - 40_000, rules, START)).toBe("none");
    expect(s.step(true, controllerState(), END - 40_000, rules, START)).toBe(
      "start",
    );
    expect(s.rounds()).toEqual([1]);
  });

  it("follows a deck that ends with the fit still left by the next one, as round 2, then round 3", () => {
    const s = stepper();
    playFirst(s, "d1", START + 100_000);
    expect(
      s.step(
        true,
        done("d1"),
        START + 100_000 + NEXT_BOARD_DELAY_MS - 1,
        rules,
        START,
      ),
    ).toBe("none");
    const second = START + 100_000 + NEXT_BOARD_DELAY_MS;
    expect(s.step(true, done("d1"), second, rules, START)).toBe("start");
    s.step(true, PENDING, second, rules, START);
    s.step(true, working("d2"), second + 100, rules, START);
    s.step(true, done("d2"), START + 200_000, rules, START);
    expect(
      s.step(
        true,
        done("d2"),
        START + 200_000 + NEXT_BOARD_DELAY_MS,
        rules,
        START,
      ),
    ).toBe("start");
    expect(s.rounds()).toEqual([1, 2, 3]);
  });

  it("starts the next deck with exactly the fit left when it is due", () => {
    const s = stepper();
    playFirst(s, "d1", END - FIT - NEXT_BOARD_DELAY_MS);
    expect(s.step(true, done("d1"), END - FIT, rules, START)).toBe("start");
    expect(s.rounds()).toEqual([1, 2]);
  });

  it("runs the next deck's wait from the terminal frame, and starts at the end of it with the fit left", () => {
    const frameAt = END - FIT - NEXT_BOARD_DELAY_MS;
    const seenAt = frameAt + 1_000;
    const s = stepper();
    playFirst(s, "d1", seenAt, rules, frameAt);
    expect(
      s.step(
        true,
        done("d1"),
        frameAt + NEXT_BOARD_DELAY_MS,
        rules,
        START,
        frameAt,
      ),
    ).toBe("start");
    expect(s.rounds()).toEqual([1, 2]);
  });

  it("never starts with less than the fit left at the moment it is sent, after a normal poll delay", () => {
    // The frame predicted a fit; the start, 1 s on, finds 1 s less than it.
    const frameAt = END - FIT - NEXT_BOARD_DELAY_MS;
    const s = stepper();
    playFirst(s, "d1", frameAt + 1_000, rules, frameAt);
    expect(
      s.step(
        true,
        done("d1"),
        frameAt + NEXT_BOARD_DELAY_MS + 1_000,
        rules,
        START,
        frameAt,
      ),
    ).toBe("rest");
    expect(s.rounds()).toEqual([1]);
  });

  it("never starts with less than the fit left when the controller became ready late", () => {
    const frameAt = END - FIT - NEXT_BOARD_DELAY_MS;
    const s = stepper();
    expect(s.step(true, controllerState(), START, rules, START)).toBe("start");
    s.step(true, PENDING, START, rules, START);
    s.step(true, working("d1"), START + 100, rules, START);
    // The end is seen with the controller not ready, so the start waits.
    const away = controllerState({
      task: task("d1", "TASK_STATE_COMPLETED"),
      canStart: false,
    });
    expect(s.step(true, away, frameAt + 1_000, rules, START, frameAt)).toBe(
      "none",
    );
    // Ready 5 s from the segment's end: the fit is checked now, not at the frame.
    expect(s.step(true, done("d1"), END - 5_000, rules, START, frameAt)).toBe(
      "rest",
    );
    expect(s.rounds()).toEqual([1]);
  });

  it("ignores a final frame from before the last start, waiting from the poll's sighting", () => {
    const seenAt = START + 50_000;
    const s = stepper();
    s.step(true, controllerState(), START, rules, START);
    s.step(true, PENDING, START, rules, START);
    s.step(true, working("d1"), START + 100, rules, START);
    const stale = START - 1_000;
    expect(s.step(true, done("d1"), seenAt, rules, START, stale)).toBe("none");
    expect(
      s.step(
        true,
        done("d1"),
        seenAt + NEXT_BOARD_DELAY_MS - 1,
        rules,
        START,
        stale,
      ),
    ).toBe("none");
    expect(
      s.step(
        true,
        done("d1"),
        seenAt + NEXT_BOARD_DELAY_MS,
        rules,
        START,
        stale,
      ),
    ).toBe("start");
  });

  it("ignores a final frame stamped after now, waiting from the poll's sighting", () => {
    const seenAt = START + 50_000;
    const s = stepper();
    s.step(true, controllerState(), START, rules, START);
    s.step(true, PENDING, START, rules, START);
    s.step(true, working("d1"), START + 100, rules, START);
    const future = seenAt + 5_000;
    expect(s.step(true, done("d1"), seenAt, rules, START, future)).toBe("none");
    expect(
      s.step(
        true,
        done("d1"),
        seenAt + NEXT_BOARD_DELAY_MS,
        rules,
        START,
        future,
      ),
    ).toBe("start");
  });

  it("forgets the last visit's played task on entering the segment again", () => {
    const s = stepper();
    s.step(true, controllerState(), START, rules, START);
    s.step(true, working("d1"), START + 100, rules, START);
    expect(s.state().playedTaskId).toBe("d1");
    s.step(false, done("d1"), START + 200, rules, START);
    s.step(true, done("d1"), START + 300, rules, START);
    expect(s.state().playedTaskId).toBeNull();
  });

  it("rests where a deck seen ended that late is due with 1 ms less than the fit left, and on every step to the segment's end", () => {
    const s = stepper();
    playFirst(s, "d1", END - FIT - NEXT_BOARD_DELAY_MS + 1);
    expect(s.step(true, done("d1"), END - FIT, rules, START)).toBe("none");
    for (let now = END - FIT + 1; now <= END; now += 1_000) {
      expect(s.step(true, done("d1"), now, rules, START)).toBe("rest");
    }
    expect(s.step(true, done("d1"), END, rules, START)).toBe("rest");
    // No attempt stamped: the first deck's start is still the last.
    expect(s.state().lastStartAt).toBe(START);
    expect(s.rounds()).toEqual([1]);
  });

  it("never rests while a task is live or a Start is pending", () => {
    const s = stepper();
    playFirst(s, "d1", END - FIT - NEXT_BOARD_DELAY_MS + 1);
    expect(s.step(true, working("hand"), END - FIT + 1, rules, START)).toBe(
      "none",
    );
    expect(s.step(true, PENDING, END - 10_000, rules, START)).toBe("none");
    expect(s.actions.map(({ action }) => action)).toEqual(["start"]);
  });

  it("never rests outside the segment", () => {
    const s = stepper();
    playFirst(s, "d1", END - FIT - NEXT_BOARD_DELAY_MS + 1);
    for (const now of [END - FIT + 1, END, END + 60_000]) {
      expect(s.step(false, done("d1"), now, rules, START)).toBe("none");
    }
  });

  it("never rests with a null fit, whatever time is left", () => {
    const s = stepper();
    playFirst(s, "b1", END - NEXT_BOARD_DELAY_MS, boards);
    for (const now of [END, END + 60_000]) {
      expect(s.step(true, done("b1"), now, boards, START)).toBe("none");
    }
  });

  it("never rests before a task has ended in this visit", () => {
    const fresh = stepper();
    expect(fresh.step(true, controllerState(), END, rules, START)).toBe("none");
    // A task that ended before the segment is not one of this visit.
    const old = stepper();
    old.step(false, done("old"), START - 60_000, rules, null);
    expect(old.step(true, done("old"), END, rules, START)).toBe("none");
    expect(old.step(true, done("old"), END + 60_000, rules, START)).toBe(
      "none",
    );
  });

  it("starts nothing once the segment's time is up, the first deck included", () => {
    for (const with_ of [rules, boards]) {
      const s = stepper();
      expect(s.step(true, controllerState(), END, with_, START)).toBe("none");
      expect(s.step(true, controllerState(), END + 60_000, with_, START)).toBe(
        "none",
      );
      expect(s.actions).toEqual([]);
    }
  });

  it("with no segment start known, starts the first deck and rests once the next is due", () => {
    const s = stepper();
    expect(s.step(true, controllerState(), 0, rules, null)).toBe("start");
    s.step(true, working("d1"), 100, rules, null);
    expect(s.step(true, done("d1"), 10_000, rules, null)).toBe("none");
    for (const now of [27_000, 100_000, 1_000_000]) {
      expect(s.step(true, done("d1"), now, rules, null)).toBe("rest");
    }
    expect(s.rounds()).toEqual([1]);
  });

  it("retries the first deck's rejected start after the delay whatever time is left", () => {
    const s = stepper();
    const rejected = ended("r1", "TASK_STATE_REJECTED");
    expect(s.step(true, controllerState(), END - 40_000, rules, START)).toBe(
      "start",
    );
    s.step(true, PENDING, END - 40_000, rules, START);
    expect(s.step(true, rejected, END - 39_900, rules, START)).toBe("none");
    expect(
      s.step(true, rejected, END - 40_000 + NEXT_BOARD_DELAY_MS, rules, START),
    ).toBe("start");
    expect(s.rounds()).toEqual([1, 1]);
  });

  it("retries a later round's rejected start as the same round, checking the fit again", () => {
    const s = stepper();
    const rejected = ended("r2", "TASK_STATE_REJECTED");
    playFirst(s, "d1", START + 100_000);
    const due = START + 100_000 + NEXT_BOARD_DELAY_MS;
    expect(s.step(true, done("d1"), due, rules, START)).toBe("start");
    s.step(true, PENDING, due, rules, START);
    s.step(true, rejected, due + 100, rules, START);
    expect(
      s.step(true, rejected, due + NEXT_BOARD_DELAY_MS, rules, START),
    ).toBe("start");
    expect(s.rounds()).toEqual([1, 2, 2]);

    // Due with exactly the fit left, refused, and the retry no longer fits:
    // it rests where the retry is due.
    const late = stepper();
    playFirst(late, "d1", END - FIT - NEXT_BOARD_DELAY_MS);
    expect(late.step(true, done("d1"), END - FIT, rules, START)).toBe("start");
    late.step(true, PENDING, END - FIT, rules, START);
    const retry = END - FIT + NEXT_BOARD_DELAY_MS;
    for (let now = END - FIT + 100; now < retry; now += 1_000) {
      expect(late.step(true, rejected, now, rules, START)).toBe("none");
    }
    for (let now = retry; now <= END; now += 1_000) {
      expect(late.step(true, rejected, now, rules, START)).toBe("rest");
    }
    expect(late.state().lastStartAt).toBe(END - FIT);
    expect(late.rounds()).toEqual([1, 2]);
  });

  it("counts a canceled deck as a round ended", () => {
    const s = stepper();
    const canceled = ended("d1", "TASK_STATE_CANCELED");
    s.step(true, controllerState(), START, rules, START);
    s.step(true, working("d1"), START + 100, rules, START);
    s.step(true, canceled, START + 50_000, rules, START);
    expect(
      s.step(
        true,
        canceled,
        START + 50_000 + NEXT_BOARD_DELAY_MS,
        rules,
        START,
      ),
    ).toBe("start");
    expect(s.rounds()).toEqual([1, 2]);
  });

  it("does not count a task that ended before the segment", () => {
    const s = stepper();
    const old = done("old");
    s.step(false, old, START - 60_000, rules, null);
    expect(s.step(true, old, END - 40_000, rules, START)).toBe("start");
    expect(s.rounds()).toEqual([1]);
  });

  it("starts round 1 again when the show re-enters the segment", () => {
    const s = stepper();
    playFirst(s, "d1", START + 100_000);
    s.step(
      true,
      done("d1"),
      START + 100_000 + NEXT_BOARD_DELAY_MS,
      rules,
      START,
    );
    s.step(true, working("d2"), START + 120_000, rules, START);
    s.step(true, done("d2"), START + 130_000, rules, START);
    s.step(false, done("d2"), END, rules, START);
    const again = END + 600_000;
    expect(s.step(true, done("d2"), again, rules, again)).toBe("start");
    expect(s.rounds()).toEqual([1, 2, 1]);
  });

  it("repeats a board on the same steps whatever time is left", () => {
    const steps = (with_: AutoplayRules) => {
      const s = stepper();
      playFirst(s, "b1", END - NEXT_BOARD_DELAY_MS - 5_000, with_);
      s.step(true, done("b1"), END - 5_000, with_, START);
      return s.rounds();
    };
    expect(steps(rules)).toEqual([1]);
    expect(steps(boards)).toEqual([1, 2]);
  });
});

describe("restAfterState", () => {
  const FIT = 200_000;
  const rules: AutoplayRules = {
    segmentMs: 540_000,
    nextTaskFitMs: FIT,
    viewType: "hilo",
  };
  const START = 1_000_000;
  const END = START + 540_000;
  // The latest the last deck can end and the next still fit at its start.
  const LAST_FIT = END - FIT - NEXT_BOARD_DELAY_MS;
  const deck = (status: GameHiLoFrame["status"]): GameHiLoFrame => ({
    type: "hilo",
    rev: 9,
    status,
    run: 0,
    left: 0,
    calls: 0,
    card: "7H",
    higher: 0,
    lower: 0,
    ifHigher: 0,
    ifLower: 0,
    rungs: [],
    banked: 0,
    trail: [],
  });
  const rest = (
    overrides: Partial<Parameters<typeof restAfterState>[0]> = {},
  ) =>
    restAfterState({
      active: true,
      rules,
      segmentStartedAt: START,
      view: deck("over"),
      now: LAST_FIT + 1,
      tracked: true,
      ...overrides,
    });

  it.each(["over", "canceled"] as const)(
    "holds in the segment after the deck's %s frame when the next deck's earliest start leaves under the fit",
    (status) => {
      expect(rest({ view: deck(status) })).toBe(true);
    },
  );

  it("holds when the next deck's earliest start falls past the segment's end", () => {
    expect(rest({ now: END - NEXT_BOARD_DELAY_MS + 1 })).toBe(true);
    expect(rest({ now: END + 1_000 })).toBe(true);
  });

  it("holds for a deck that ends 1 ms before the segment's end", () => {
    expect(rest({ now: END - 1 })).toBe(true);
  });

  it("holds when the segment's start is not known", () => {
    expect(rest({ segmentStartedAt: null, now: START })).toBe(true);
  });

  it("does not hold with exactly the fit left at the next deck's start", () => {
    expect(rest({ now: LAST_FIT })).toBe(false);
  });

  it("does not hold while the deck plays, before any frame, or outside the segment", () => {
    expect(rest({ view: deck("playing") })).toBe(false);
    expect(rest({ view: null })).toBe(false);
    expect(rest({ active: false })).toBe(false);
  });

  it("does not hold for a task autoplay did not track, which it will not count as a round", () => {
    expect(rest({ tracked: false })).toBe(false);
  });

  it("does not hold after another game's finished frame, which autoplay does not count", () => {
    const board: GameBoardFrame = {
      type: "board",
      rev: 3,
      cols: 2,
      rows: 1,
      mines: 1,
      cells: "1.",
      status: "won",
    };
    expect(rest({ view: board, now: LAST_FIT + 1 })).toBe(false);
    expect(rest({ view: deck("over"), now: LAST_FIT + 1 })).toBe(true);
  });

  it("does not hold with a null fit or no rules", () => {
    expect(
      rest({
        rules: { segmentMs: 540_000, nextTaskFitMs: null, viewType: "hilo" },
        now: END,
      }),
    ).toBe(false);
    expect(rest({ rules: null, now: END })).toBe(false);
  });
});

describe("inBoardSegment", () => {
  const snapshot = (
    status: DirectorSnapshot["status"],
    segmentIndex: number | null,
  ) => ({ status, segmentIndex }) as DirectorSnapshot;

  it.each([
    ["Minesweeper", MINESWEEPER_SHOW_PLAN],
    ["High-Low", HIGH_LOW_SHOW_PLAN],
  ])("holds only while a running show is in the %s segment", (_, plan) => {
    expect(inBoardSegment(null, plan)).toBe(false);
    expect(inBoardSegment(snapshot("running", null), plan)).toBe(false);
    expect(inBoardSegment(snapshot("running", 0), plan)).toBe(false);
    expect(inBoardSegment(snapshot("running", 1), plan)).toBe(true);
    // The ending has begun.
    expect(inBoardSegment(snapshot("running", 2), plan)).toBe(false);
    // Stopped mid-segment.
    expect(inBoardSegment(snapshot("stopped", 1), plan)).toBe(false);
  });

  it("never holds on the default plan", () => {
    for (let index = 0; index < DEFAULT_SHOW_PLAN.segments.length; index++) {
      expect(
        inBoardSegment(snapshot("running", index), DEFAULT_SHOW_PLAN),
      ).toBe(false);
    }
  });
});

// The real controller, driven the way useBoardAutoplay drives it.
const POLL_MS = 1_000;
const BEGINNER: GameStartRequest = {
  text: "start board beginner",
  data: HARU_PLAY_STYLE,
};
const card: AgentCard = {
  name: "Minesweeper",
  description: "One board per task",
  version: "0.1.0",
  supportedInterfaces: [
    {
      url: "http://127.0.0.1:3003/a2a",
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
    },
  ],
  capabilities: { streaming: false },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: [],
};

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

function at<T>(list: T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`nothing at ${index}`);
  return item;
}

async function readyController() {
  const starts: Deferred<A2ATask>[] = [];
  const gets: { id: string; reply: Deferred<A2ATask> }[] = [];
  const cancels: { id: string; reply: Deferred<A2ATask> }[] = [];
  const client: GameTaskClient = {
    discover: () => Promise.resolve(card),
    start: vi.fn(() => {
      const reply = deferred<A2ATask>();
      starts.push(reply);
      return reply.promise;
    }),
    getTask: (id) => {
      const reply = deferred<A2ATask>();
      gets.push({ id, reply });
      return reply.promise;
    },
    cancelTask: vi.fn((id: string) => {
      const reply = deferred<A2ATask>();
      cancels.push({ id, reply });
      return reply.promise;
    }),
  };
  const controller = createGameTaskController({
    client,
    pollMs: POLL_MS,
    onChange: () => {},
  });
  controller.setConnected(true);
  await flush();
  expect(controller.getState().canStart).toBe(true);

  let state: AutoplayState = INITIAL_AUTOPLAY_STATE;
  const drive = (active: boolean) => {
    const result = stepAutoplay(state, {
      active,
      task: controller.getState(),
      now: Date.now(),
      segmentStartedAt: null,
    });
    state = result.state;
    if (result.action === "start") controller.start(BEGINNER);
    if (result.action === "cancel") controller.cancel();
    return result.action;
  };
  return {
    client,
    controller: controller as GameTaskController,
    starts,
    gets,
    cancels,
    drive,
  };
}

describe("autoplay with the real task controller", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancels a board whose Start settles after the show stopped", async () => {
    const { client, controller, starts, cancels, drive } =
      await readyController();
    expect(drive(true)).toBe("start");
    expect(controller.getState().pending).toBe(true);

    // Stopped while the Start is out: canCancel is false, so nothing is sent.
    expect(drive(false)).toBe("none");
    expect(drive(false)).toBe("none");
    expect(client.cancelTask).not.toHaveBeenCalled();

    at(starts, 0).resolve(task("t1", "TASK_STATE_WORKING"));
    await flush();
    expect(drive(false)).toBe("cancel");
    expect(cancels.map(({ id }) => id)).toEqual(["t1"]);
    expect(drive(false)).toBe("none");
    expect(client.cancelTask).toHaveBeenCalledTimes(1);
  });

  it("drops the debt when the late Start is rejected", async () => {
    const { client, controller, starts, drive } = await readyController();
    drive(true);
    drive(false);
    at(starts, 0).resolve(task("r1", "TASK_STATE_REJECTED"));
    await flush();
    expect(controller.getState().pending).toBe(false);
    for (let i = 0; i < 3; i += 1) expect(drive(false)).toBe("none");

    // A board started by hand later is not the one the stopped show owed.
    controller.start(BEGINNER);
    at(starts, 1).resolve(task("hand", "TASK_STATE_WORKING"));
    await flush();
    expect(controller.getState().canCancel).toBe(true);
    for (let i = 0; i < 3; i += 1) expect(drive(false)).toBe("none");
    expect(client.cancelTask).not.toHaveBeenCalled();
  });

  it("sends one cancel even when the game refuses it for a finished board", async () => {
    const { client, controller, starts, gets, cancels, drive } =
      await readyController();
    drive(true);
    at(starts, 0).resolve(task("t1", "TASK_STATE_WORKING"));
    await flush();

    // The board finished between polls; the cache still says WORKING.
    expect(drive(false)).toBe("cancel");
    at(cancels, 0).reply.reject(
      new GameTaskError("Task is not cancelable", A2A_TASK_NOT_CANCELABLE),
    );
    await flush();
    expect(controller.getState().task?.status.state).toBe("TASK_STATE_WORKING");
    expect(controller.getState().canCancel).toBe(true);
    for (let i = 0; i < 3; i += 1) expect(drive(false)).toBe("none");
    expect(client.cancelTask).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(POLL_MS);
    const done: A2ATask = {
      ...task("t1", "TASK_STATE_COMPLETED"),
      artifacts: [
        { artifactId: "board-result", parts: [{ text: "You won the board." }] },
      ],
    };
    at(gets, 0).reply.resolve(done);
    await flush();
    expect(controller.getState().task).toEqual(done);
    expect(drive(false)).toBe("none");
    expect(client.cancelTask).toHaveBeenCalledTimes(1);
  });
});
