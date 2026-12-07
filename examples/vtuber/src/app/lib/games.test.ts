import { describe, expect, it } from "vitest";

import type { A2ATask, A2ATaskState } from "../../game/a2a";
import { parseHighLowStyle } from "../../game/high-low/style";
import {
  GAME_MAX_TEXT_LENGTH,
  type GameBoardFrame,
  type GameHiLoFrame,
  type GameViewFrame,
} from "../../game/protocol";
import { HARU_HIGH_LOW_STYLE, HARU_PLAY_STYLE } from "./character";
import type { GameTaskControllerState } from "./game-task-controller";
import {
  GAMES,
  defaultGameSettings,
  startRequestOf,
  gameLocked,
  gameOfPlan,
  gameOfSegment,
  showGame,
  visibleView,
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
  calls: 50,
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
    expect(GAMES.minesweeper.startRequest({ difficulty: "beginner" })).toEqual({
      text: "start board beginner",
      data: HARU_PLAY_STYLE,
    });
    expect(
      GAMES.minesweeper.startRequest({ difficulty: "intermediate" }),
    ).toEqual({
      text: "start board intermediate",
      data: HARU_PLAY_STYLE,
    });
  });

  it("gives each game its own default settings, and builds the picked game's request from its slice", () => {
    const settings = defaultGameSettings();
    expect(settings.minesweeper).toEqual({ difficulty: "intermediate" });
    expect(settings["high-low"]).toEqual({});
    expect(startRequestOf("minesweeper", settings).text).toBe(
      "start board intermediate",
    );
    expect(startRequestOf("high-low", settings).text).toBe("start high-low");
  });

  it("starts High-Low with Haru's style, which the game accepts", () => {
    const request = GAMES["high-low"].startRequest({});
    expect(request).toEqual({
      text: "start high-low",
      data: HARU_HIGH_LOW_STYLE,
    });
    expect(parseHighLowStyle(request.data)).toEqual({
      success: true,
      style: HARU_HIGH_LOW_STYLE,
    });
  });

  it("repeats Minesweeper's boards to the segment's end and fits High-Low's decks in it", () => {
    expect(GAMES.minesweeper.nextTaskFitMs).toBeNull();
    const fit = GAMES["high-low"].nextTaskFitMs;
    expect(HIGH_LOW_SEGMENT).toMatchObject({ durationMs: 540_000 });
    expect(fit).toBeGreaterThan(0);
    expect(fit).toBeLessThan(540_000);
  });

  it("gives High-Low a note for when no further round fits, and Minesweeper none", () => {
    expect(GAMES["high-low"].restNote).toBe(
      "You have finished playing High-Low for now: that was the last deck, and no other one starts. The stream goes on, so you keep chatting with the viewers.",
    );
    // It is written into the game's state slot, so the game's own cap holds.
    expect([...(GAMES["high-low"].restNote ?? "")].length).toBeLessThanOrEqual(
      GAME_MAX_TEXT_LENGTH,
    );
    expect(GAMES.minesweeper.restNote).toBeNull();
  });

  it("carries the round in High-Low's start command, past the first", () => {
    const settings = defaultGameSettings();
    const first = { text: "start high-low", data: HARU_HIGH_LOW_STYLE };
    expect(startRequestOf("high-low", settings)).toEqual(first);
    expect(startRequestOf("high-low", settings, 1)).toEqual(first);
    expect(startRequestOf("high-low", settings, 3)).toEqual({
      text: "start high-low round 3",
      data: HARU_HIGH_LOW_STYLE,
    });
  });

  it("sends Minesweeper the same request at any round", () => {
    const settings = defaultGameSettings();
    const board = startRequestOf("minesweeper", settings);
    expect(board).toEqual({
      text: "start board intermediate",
      data: HARU_PLAY_STYLE,
    });
    expect(startRequestOf("minesweeper", settings, 1)).toEqual(board);
    expect(startRequestOf("minesweeper", settings, 3)).toEqual(board);
  });

  it("finds the game a plan runs", () => {
    expect(gameOfPlan(MINESWEEPER_SHOW_PLAN)).toBe("minesweeper");
    expect(gameOfPlan(HIGH_LOW_SHOW_PLAN)).toBe("high-low");
    expect(gameOfPlan(DEFAULT_SHOW_PLAN)).toBeNull();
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

describe("visibleView", () => {
  const lostBoard: GameViewFrame = { ...BOARD, status: "lost" };
  const overDeck: GameViewFrame = { ...DECK, status: "over" };

  it("shows nothing before a frame", () => {
    expect(visibleView(null, "minesweeper")).toBeNull();
  });

  it("keeps a finished game's frame while that game is picked", () => {
    expect(visibleView(lostBoard, "minesweeper")).toBe(lostBoard);
    expect(visibleView(overDeck, "high-low")).toBe(overDeck);
  });

  it("hides a finished game's frame once the other game is picked", () => {
    expect(visibleView(lostBoard, "high-low")).toBeNull();
    expect(visibleView(overDeck, "minesweeper")).toBeNull();
    expect(
      visibleView({ ...BOARD, status: "canceled" }, "high-low"),
    ).toBeNull();
  });

  it("shows a game in play whichever is picked", () => {
    expect(visibleView(BOARD, "high-low")).toBe(BOARD);
    expect(visibleView(DECK, "minesweeper")).toBe(DECK);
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
