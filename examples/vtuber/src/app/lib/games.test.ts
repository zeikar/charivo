import { describe, expect, it } from "vitest";

import type { A2ATask, A2ATaskState } from "../../game/a2a";
import { parseHighLowStyle } from "../../game/high-low/style";
import type {
  GameBoardFrame,
  GameHiLoFrame,
  GameViewFrame,
} from "../../game/protocol";
import { HARU_HIGH_LOW_STYLE, HARU_PLAY_STYLE } from "./character";
import type { GameTaskControllerState } from "./game-task-controller";
import {
  GAMES,
  gameLocked,
  gameOfSegment,
  showGame,
  type ShowLifecycle,
} from "./games";
import {
  DEFAULT_SHOW_PLAN,
  HIGH_LOW_SEGMENT,
  HIGH_LOW_SHOW_PLAN,
  MINESWEEPER_SEGMENT,
  MINESWEEPER_SHOW_PLAN,
} from "./show-plan";

const BOARD: GameBoardFrame = {
  type: "board",
  rev: 3,
  cols: 2,
  rows: 1,
  mines: 1,
  cells: "1.",
  status: "playing",
};

const DECK: GameHiLoFrame = {
  type: "hilo",
  rev: 3,
  status: "playing",
  run: 1,
  left: 50,
  card: "7H",
  higher: 28,
  lower: 20,
  ifHigher: 175,
  ifLower: 245,
  rungs: [],
  banked: 0,
  trail: [],
};

function controller(
  task: A2ATask | null,
  pending = false,
): GameTaskControllerState {
  return {
    agentName: "Game",
    task,
    pending,
    canStart: !pending,
    canCancel: false,
    notice: null,
  };
}

function held(state: A2ATaskState): GameTaskControllerState {
  return controller({ id: "t1", contextId: "t1", status: { state } });
}

const IDLE = controller(null);

describe("GAMES", () => {
  it("starts Minesweeper as today: the board command and Haru's play style", () => {
    expect(GAMES.minesweeper.startRequest("beginner")).toEqual({
      text: "start board beginner",
      data: HARU_PLAY_STYLE,
    });
    expect(GAMES.minesweeper.startRequest("intermediate")).toEqual({
      text: "start board intermediate",
      data: HARU_PLAY_STYLE,
    });
  });

  it("starts High-Low with Haru's style, which the game accepts", () => {
    const request = GAMES["high-low"].startRequest("intermediate");
    expect(request).toEqual({
      text: "start high-low",
      data: HARU_HIGH_LOW_STYLE,
    });
    expect(parseHighLowStyle(request.data)).toEqual({
      success: true,
      style: HARU_HIGH_LOW_STYLE,
    });
  });

  it("maps each game to its plan, segment and view frame type", () => {
    expect(GAMES.minesweeper).toMatchObject({
      plan: MINESWEEPER_SHOW_PLAN,
      segment: MINESWEEPER_SEGMENT,
      viewType: "board",
    });
    expect(GAMES["high-low"]).toMatchObject({
      plan: HIGH_LOW_SHOW_PLAN,
      segment: HIGH_LOW_SEGMENT,
      viewType: "hilo",
    });
  });
});

describe("gameOfSegment", () => {
  it("maps each game segment back to its game and any other to null", () => {
    expect(gameOfSegment(MINESWEEPER_SEGMENT)).toBe("minesweeper");
    expect(gameOfSegment(HIGH_LOW_SEGMENT)).toBe("high-low");
    for (const segment of DEFAULT_SHOW_PLAN.segments) {
      expect(gameOfSegment(segment)).toBeNull();
    }
    expect(gameOfSegment(undefined)).toBeNull();
  });
});

describe("showGame", () => {
  it("gives a playing frame's game whatever the pick", () => {
    expect(showGame("minesweeper", DECK)).toBe("high-low");
    expect(showGame("high-low", DECK)).toBe("high-low");
    expect(showGame("high-low", BOARD)).toBe("minesweeper");
    expect(showGame("minesweeper", BOARD)).toBe("minesweeper");
  });

  it("gives the pick with no view or a frame that has ended", () => {
    const ended: GameViewFrame[] = [
      { ...BOARD, status: "won" },
      { ...BOARD, status: "lost" },
      { ...BOARD, status: "canceled" },
      { ...DECK, status: "over" },
      { ...DECK, status: "canceled" },
    ];
    expect(showGame("minesweeper", null)).toBe("minesweeper");
    expect(showGame("high-low", null)).toBe("high-low");
    for (const view of ended) {
      expect(showGame("minesweeper", view)).toBe("minesweeper");
      expect(showGame("high-low", view)).toBe("high-low");
    }
  });
});

describe("gameLocked", () => {
  const ALL: ShowLifecycle[] = ["idle", "starting", "running", "stopping"];

  it("locks while a Start or Cancel is in flight, before any task is held", () => {
    for (const lifecycle of ALL) {
      expect(
        gameLocked(controller(null, true), lifecycle, DEFAULT_SHOW_PLAN),
      ).toBe("task");
    }
  });

  it("locks while the held task is working, connected or not", () => {
    // The controller keeps the task across a drop, so the state is the same.
    for (const lifecycle of ALL) {
      expect(
        gameLocked(held("TASK_STATE_WORKING"), lifecycle, DEFAULT_SHOW_PLAN),
      ).toBe("task");
    }
  });

  it("locks while a show is starting, whatever plan the last show left", () => {
    for (const plan of [
      DEFAULT_SHOW_PLAN,
      MINESWEEPER_SHOW_PLAN,
      HIGH_LOW_SHOW_PLAN,
    ]) {
      expect(gameLocked(IDLE, "starting", plan)).toBe("starting");
    }
  });

  it("locks while a show on either game plan is running or stopping", () => {
    for (const plan of [MINESWEEPER_SHOW_PLAN, HIGH_LOW_SHOW_PLAN]) {
      expect(gameLocked(IDLE, "running", plan)).toBe("show");
      expect(gameLocked(IDLE, "stopping", plan)).toBe("show");
    }
  });

  it("unlocks an idle show with no live task and nothing pending", () => {
    for (const plan of [
      DEFAULT_SHOW_PLAN,
      MINESWEEPER_SHOW_PLAN,
      HIGH_LOW_SHOW_PLAN,
    ]) {
      expect(gameLocked(IDLE, "idle", plan)).toBeNull();
    }
  });

  it("unlocks a running or stopping show on the default plan", () => {
    expect(gameLocked(IDLE, "running", DEFAULT_SHOW_PLAN)).toBeNull();
    expect(gameLocked(IDLE, "stopping", DEFAULT_SHOW_PLAN)).toBeNull();
  });

  it("unlocks once the task is completed, canceled or rejected", () => {
    for (const state of [
      "TASK_STATE_COMPLETED",
      "TASK_STATE_CANCELED",
      "TASK_STATE_REJECTED",
    ] as const) {
      expect(gameLocked(held(state), "idle", DEFAULT_SHOW_PLAN)).toBeNull();
      expect(gameLocked(held(state), "running", DEFAULT_SHOW_PLAN)).toBeNull();
    }
  });
});
