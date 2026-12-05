// The games the show can run on the live game process: per game, what the
// panel calls it, the plan a show on it runs, the view frame it draws from and
// the start request the panel sends. One pick decides all of them.
import type { Segment, ShowPlan } from "../../director";
import { isTerminalTaskState } from "../../game/a2a";
import type { Difficulty } from "../../game/minesweeper/board";
import type { GameViewFrame } from "../../game/protocol";
import { HARU_HIGH_LOW_STYLE, HARU_PLAY_STYLE } from "./character";
import type { GameStartRequest } from "./game-task-client";
import type { GameTaskControllerState } from "./game-task-controller";
import {
  HIGH_LOW_SEGMENT,
  HIGH_LOW_SHOW_PLAN,
  MINESWEEPER_SEGMENT,
  MINESWEEPER_SHOW_PLAN,
} from "./show-plan";

/** Where the show is in its run; useVtuberShow holds it. */
export type ShowLifecycle = "idle" | "starting" | "running" | "stopping";

export interface GameEntry<S> {
  label: string;
  /** What one task plays, for the Start button: "board", "deck". */
  taskNoun: string;
  plan: ShowPlan;
  segment: Segment;
  viewType: GameViewFrame["type"];
  /**
   * Whether autoplay starts only one task per segment. A deck runs minutes
   * (the longest measured 477.4 s of the segment's 540 s), so a second one
   * could not finish; boards repeat.
   */
  oneTaskPerSegment: boolean;
  /** What the operator can set for this game, as it starts. */
  defaultSettings: S;
  /** Builds the request the shared launch path sends; the game owns its settings. */
  startRequest(settings: S): GameStartRequest;
}

const defineGame = <S>(entry: GameEntry<S>): GameEntry<S> => entry;

export const GAMES = {
  minesweeper: defineGame<{ difficulty: Difficulty }>({
    label: "Minesweeper",
    taskNoun: "board",
    plan: MINESWEEPER_SHOW_PLAN,
    segment: MINESWEEPER_SEGMENT,
    viewType: "board",
    oneTaskPerSegment: false,
    defaultSettings: { difficulty: "intermediate" },
    startRequest: ({ difficulty }) => ({
      text: `start board ${difficulty}`,
      data: HARU_PLAY_STYLE,
    }),
  }),
  "high-low": defineGame<Record<string, never>>({
    label: "High-Low",
    taskNoun: "deck",
    plan: HIGH_LOW_SHOW_PLAN,
    segment: HIGH_LOW_SEGMENT,
    viewType: "hilo",
    oneTaskPerSegment: true,
    defaultSettings: {},
    startRequest: () => ({ text: "start high-low", data: HARU_HIGH_LOW_STYLE }),
  }),
};

export type GameId = keyof typeof GAMES;

/** Every game's settings, keyed by game. */
export type GameSettings = {
  [K in GameId]: (typeof GAMES)[K]["defaultSettings"];
};

export function defaultGameSettings(): GameSettings {
  return {
    minesweeper: { ...GAMES.minesweeper.defaultSettings },
    "high-low": { ...GAMES["high-low"].defaultSettings },
  };
}

/** The request the picked game starts with, from its own slice of the settings. */
export function startRequestOf(
  id: GameId,
  settings: GameSettings,
): GameStartRequest {
  const entry: GameEntry<unknown> = GAMES[id];
  return entry.startRequest(settings[id]);
}

export const GAME_IDS = Object.keys(GAMES) as GameId[];

/** The game a show on `plan` runs; null for a plan with no game segment. */
export function gameOfPlan(plan: ShowPlan): GameId | null {
  return GAME_IDS.find((id) => GAMES[id].plan === plan) ?? null;
}

/** The game whose segment this is; null for any other segment. */
export function gameOfSegment(segment: Segment | undefined): GameId | null {
  return GAME_IDS.find((id) => GAMES[id].segment === segment) ?? null;
}

/**
 * The game a show starting now runs: a frame still in play decides over the
 * pick, so a page reloaded mid-deck shows the deck that is on.
 */
export function showGame(pick: GameId, view: GameViewFrame | null): GameId {
  if (view?.status !== "playing") return pick;
  return GAME_IDS.find((id) => GAMES[id].viewType === view.type) ?? pick;
}

/**
 * The frame the page shows for the picked game: a finished game's last frame
 * stays up until the next one replaces it, but not once another game is picked.
 */
export function visibleView(
  view: GameViewFrame | null,
  pick: GameId,
): GameViewFrame | null {
  if (view === null) return null;
  if (view.status !== "playing" && view.type !== GAMES[pick].viewType) {
    return null;
  }
  return view;
}

/** A Start or Cancel is in flight, or the task it settled on has not ended. */
export function taskBusy(state: GameTaskControllerState): boolean {
  return (
    state.pending ||
    (state.task !== null && !isTerminalTaskState(state.task.status.state))
  );
}

/** Why the pick cannot change now: a task is live, a show is starting, or a show runs on a game. */
export type GameLock = "task" | "starting" | "show";

export function gameLocked(
  task: GameTaskControllerState,
  lifecycle: ShowLifecycle,
  plan: ShowPlan,
): GameLock | null {
  if (taskBusy(task)) return "task";
  if (lifecycle === "starting") return "starting";
  // A show on the default plan runs no game, so a board started outside a
  // game segment stays the operator's own.
  if (
    (lifecycle === "running" || lifecycle === "stopping") &&
    GAME_IDS.some((id) => GAMES[id].plan === plan)
  ) {
    return "show";
  }
  return null;
}
