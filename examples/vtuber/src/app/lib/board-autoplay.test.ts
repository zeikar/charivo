import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DirectorSnapshot } from "../../director";
import {
  A2A_TASK_NOT_CANCELABLE,
  type A2ATask,
  type A2ATaskState,
  type AgentCard,
} from "../../game/a2a";
import { DEFAULT_OUTBOX_TIMING } from "../../game/outbox";
import { HARU_PLAY_STYLE } from "./character";
import {
  INITIAL_AUTOPLAY_STATE,
  NEXT_BOARD_DELAY_MS,
  inBoardSegment,
  nextStartAt,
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

/** Steps the pure function and records each action. */
function stepper() {
  let state: AutoplayState = INITIAL_AUTOPLAY_STATE;
  const actions: { at: number; action: AutoplayAction }[] = [];
  return {
    actions,
    state: () => state,
    step(
      active: boolean,
      controller: GameTaskControllerState,
      now: number,
      rules?: AutoplayRules | null,
    ) {
      const result = stepAutoplay(state, {
        active,
        task: controller,
        now,
        rules,
      });
      state = result.state;
      if (result.action !== "none")
        actions.push({ at: now, action: result.action });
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

describe("stepAutoplay with one task per segment", () => {
  const rules = autoplayRules(HIGH_LOW_SHOW_PLAN);

  it("reads the rule from the game: one deck, repeated boards, none by default", () => {
    expect(rules).toEqual({ oneTaskPerSegment: true });
    expect(autoplayRules(MINESWEEPER_SHOW_PLAN)).toEqual({
      oneTaskPerSegment: false,
    });
    expect(autoplayRules(DEFAULT_SHOW_PLAN)).toBeNull();
  });

  it("starts the first deck however late the game is ready", () => {
    const s = stepper();
    expect(s.step(true, controllerState({ canStart: false }), 0, rules)).toBe(
      "none",
    );
    expect(s.step(true, controllerState(), 41_000, rules)).toBe("start");
  });

  it("starts no second deck after the first ends", () => {
    const s = stepper();
    s.step(true, controllerState(), 0, rules);
    s.step(true, working("d1"), 100, rules);
    const done = ended("d1", "TASK_STATE_COMPLETED");
    for (const now of [200_000, 217_000, 300_000, 539_000]) {
      expect(s.step(true, done, now, rules)).toBe("none");
    }
    expect(s.actions.map(({ action }) => action)).toEqual(["start"]);
    // A board repeats on the same steps.
    const b = stepper();
    const sweep = autoplayRules(MINESWEEPER_SHOW_PLAN);
    b.step(true, controllerState(), 0, sweep);
    b.step(true, working("b1"), 100, sweep);
    b.step(true, done, 200_000, sweep);
    expect(b.step(true, done, 217_000, sweep)).toBe("start");
  });

  it("retries a rejected start after the delay", () => {
    const s = stepper();
    const rejected = ended("r1", "TASK_STATE_REJECTED");
    expect(s.step(true, controllerState(), 0, rules)).toBe("start");
    s.step(true, PENDING, 0, rules);
    expect(s.step(true, rejected, 100, rules)).toBe("none");
    expect(s.step(true, rejected, NEXT_BOARD_DELAY_MS, rules)).toBe("start");
  });

  it("does not count a task that ended before the segment", () => {
    const s = stepper();
    s.step(false, ended("old", "TASK_STATE_COMPLETED"), 0, rules);
    expect(
      s.step(true, ended("old", "TASK_STATE_COMPLETED"), 60_000, rules),
    ).toBe("start");
  });

  it("plays one deck again when the show re-enters the segment", () => {
    const s = stepper();
    s.step(true, controllerState(), 0, rules);
    s.step(true, working("d1"), 100, rules);
    s.step(true, ended("d1", "TASK_STATE_COMPLETED"), 10_000, rules);
    s.step(false, ended("d1", "TASK_STATE_COMPLETED"), 20_000, rules);
    expect(
      s.step(true, ended("d1", "TASK_STATE_COMPLETED"), 100_000, rules),
    ).toBe("start");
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
