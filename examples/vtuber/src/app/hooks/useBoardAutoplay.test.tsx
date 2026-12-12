// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DirectorSnapshot } from "../../director";
import type { A2ATask } from "../../game/a2a";
import type { GameHiLoFrame } from "../../game/protocol";
import { REST_NOTE_REFRESH_MS } from "../lib/board-autoplay";
import type { GameTaskControllerState } from "../lib/game-task-controller";
import { GAMES } from "../lib/games";
import { HIGH_LOW_SEGMENT, HIGH_LOW_SHOW_PLAN } from "../lib/show-plan";
import { useBoardAutoplay } from "./useBoardAutoplay";
import type { GameLink } from "./useGameLink";
import type { StateFollower } from "./useGameLink";

const actGlobal = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

const SEGMENT_MS = 540_000;
const REST_NOTE = GAMES["high-low"].restNote;

const OVER: GameHiLoFrame = {
  type: "hilo",
  rev: 9,
  status: "over",
  run: 1,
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
};

function controller(
  task: A2ATask | null,
  canStart: boolean,
): GameTaskControllerState {
  return {
    agentName: "Games",
    task,
    pending: false,
    canStart,
    canCancel: false,
    notice: null,
  };
}

const deckTask = (state: A2ATask["status"]["state"]): A2ATask => ({
  id: "d1",
  contextId: "d1",
  status: { state },
});

const snapshot = {
  status: "running",
  segmentIndex: HIGH_LOW_SHOW_PLAN.segments.indexOf(HIGH_LOW_SEGMENT),
} as DirectorSnapshot;

let root: Root;
let follower: StateFollower | null;
let segmentStartedAt: number;
const noteState = vi.fn();
const start = vi.fn();

// One component type for the whole test, so a rerender keeps its hook instance.
function Probe({
  task,
  status,
}: {
  task: A2ATask | null;
  status: GameLink["status"];
}) {
  useBoardAutoplay({
    show: {
      lifecycle: "running",
      snapshot,
      plan: HIGH_LOW_SHOW_PLAN,
      segmentStartedAt,
    },
    game: {
      // The real controller's rule: no Start while the game is unreachable.
      task: controller(task, status === "connected"),
      status,
      start,
      cancelTask: () => {},
      noteState,
      followState: (next) => {
        follower = next;
      },
    },
  });
  return null;
}

function render(task: A2ATask | null, status: GameLink["status"]) {
  act(() => root.render(<Probe task={task} status={status} />));
}

beforeEach(() => {
  actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  follower = null;
  noteState.mockClear();
  start.mockClear();
  root = createRoot(document.createElement("div"));
  // 100 s into the segment, so no next deck fits after a deck that ends now.
  segmentStartedAt = Date.now() - (SEGMENT_MS - 100_000);
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe("the rest note", () => {
  it("is forced again every minute while the game rests, not written while offline, and written again once back", () => {
    render(null, "connected");
    expect(start).toHaveBeenCalledTimes(1);
    render(deckTask("TASK_STATE_WORKING"), "connected");
    expect(follower!(OVER)).toBe(REST_NOTE);

    act(() => vi.advanceTimersByTime(REST_NOTE_REFRESH_MS));
    expect(noteState.mock.calls).toEqual([[REST_NOTE, { force: true }]]);

    // The deck is seen ended while offline: nothing is written, and no start.
    render(deckTask("TASK_STATE_COMPLETED"), "disconnected");
    act(() => vi.advanceTimersByTime(REST_NOTE_REFRESH_MS * 3));
    expect(noteState).toHaveBeenCalledTimes(1);

    // Back online, the next deck does not fit: the rest note is written once
    // by autoplay's own step, and no deck starts.
    render(deckTask("TASK_STATE_COMPLETED"), "connected");
    expect(start).toHaveBeenCalledTimes(1);
    expect(noteState).toHaveBeenCalledTimes(2);
    expect(noteState).toHaveBeenLastCalledWith(REST_NOTE);

    act(() => vi.advanceTimersByTime(REST_NOTE_REFRESH_MS));
    expect(noteState).toHaveBeenCalledTimes(3);
    expect(noteState).toHaveBeenLastCalledWith(REST_NOTE, { force: true });
  });

  it("is not written for a deck autoplay did not play, which it will not count", () => {
    // A deck that was already running when the page loaded: no task held.
    render(null, "connected");
    start.mockClear();
    expect(follower!(OVER)).toBeNull();
  });
});
