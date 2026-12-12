"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type {
  GameFeed,
  GameFeedEvent,
  GameSourceReport,
} from "../../adapters/charivo-game-source";
import {
  GAME_CONTEXT_KEY,
  GAME_EVENTS_PATH,
  GAME_HOST,
  GAME_PORT,
} from "../../game/protocol";
import type { GameMessage, GameViewFrame } from "../../game/protocol";
import {
  createGameClient,
  type GameClient,
  type GameClientStatus,
} from "../lib/game-client";
import { createLineReports, type LineReports } from "../lib/line-reports";
import { createGameTaskClient } from "../lib/game-task-client";
import {
  createGameTaskController,
  type GameTaskController,
  type GameTaskControllerState,
} from "../lib/game-task-controller";
import {
  defaultGameSettings,
  showGame,
  startRequestOf,
  taskBusy,
  type GameId,
  type GameSettings,
} from "../lib/games";

// 127.0.0.1, not localhost: the task client checks the card's interface URL
// against this origin exactly.
const GAME_BASE_URL = `http://${GAME_HOST}:${GAME_PORT}`;
const GAME_EVENTS_URL = `ws://${GAME_HOST}:${GAME_PORT}${GAME_EVENTS_PATH}`;
const TASK_POLL_MS = 1_500;
const MAX_ACTIVITY = 30;

const INITIAL_TASK_STATE: GameTaskControllerState = {
  agentName: null,
  task: null,
  pending: false,
  canStart: false,
  canCancel: false,
  notice: null,
};

export type GameActivity =
  | { kind: "message"; message: GameMessage }
  | { kind: "rejected"; reason: string }
  | GameSourceReport;

export interface GameActivityEntry {
  /** Stable across renders; the React key. */
  seq: number;
  at: number;
  activity: GameActivity;
}

/** What the show's game source needs; one object for the hook's lifetime. */
export interface GameBridge extends GameFeed {
  isConnected(): boolean;
  report(entry: GameSourceReport): void;
  /** Tells the game how each of its notifies went, and when the show runs. */
  lines: LineReports;
  /** The game the panel has picked, as of this call. */
  picked(): GameId;
  /**
   * The game a show starting now runs: `showGame(pick, view)` for the latest
   * view, which then becomes the pick. Changes nothing while the page's own
   * task is pending or live, since the frame in play is then that task's.
   */
  adopt(pick: GameId): GameId;
}

export interface GameLink {
  enabled: boolean;
  setEnabled(enabled: boolean): void;
  status: GameClientStatus;
  task: GameTaskControllerState;
  /** The latest view frame while connected; it bypasses the feed and the activity. */
  view: GameViewFrame | null;
  /** Newest first, capped. */
  activity: GameActivityEntry[];
  /** The game the next Start runs. */
  game: GameId;
  /** Refused while a Start or Cancel is pending or the task is live. */
  setGame(game: GameId): void;
  /** Each game's settings; one game's survive picking another. */
  settings: GameSettings;
  setSettings<K extends GameId>(game: K, settings: GameSettings[K]): void;
  /**
   * Starts the picked game with Haru's style for it, as the segment's `round`th
   * task (1 when omitted). Only autoplay passes a round.
   */
  start(round?: number): void;
  cancelTask(): void;
  /**
   * Writes the app's own `state` into the show's feed, replacing the last
   * one as the game's own state does; nothing is sent to the game. A text the feed's last
   * `state` already has is not written again, unless `force` is set: the
   * history window may have dropped it, though the slot still names it.
   */
  noteState(text: string, options?: { force?: boolean }): void;
  /**
   * Sets the one follower, or removes it with null: right after each game
   * `state`, in the same call, it is handed the latest view frame, and the
   * text it returns is noted. So its note lands behind the game's state.
   */
  followState(follower: StateFollower | null): void;
  bridge: GameBridge;
}

export type StateFollower = (view: GameViewFrame | null) => string | null;

export function useGameLink(): GameLink {
  const [enabled, setEnabledState] = useState(false);
  const [status, setStatus] = useState<GameClientStatus>("off");
  const [task, setTask] = useState<GameTaskControllerState>(INITIAL_TASK_STATE);
  const [view, setView] = useState<GameViewFrame | null>(null);
  const [game, setGameState] = useState<GameId>("minesweeper");
  const [settings, setSettingsState] = useState(defaultGameSettings);
  const [activity, setActivity] = useState<GameActivityEntry[]>([]);

  const enabledRef = useRef(false);
  const clientRef = useRef<GameClient | null>(null);
  const controllerRef = useRef<GameTaskController | null>(null);
  // Lives as long as the hook, so a show's subscription outlives a replaced
  // client.
  const listenersRef = useRef(new Set<(event: GameFeedEvent) => void>());
  const connectedRef = useRef(false);
  const seqRef = useRef(0);
  // Beside their state, so the show reads them at the moment it starts.
  const gameRef = useRef<GameId>("minesweeper");
  const viewRef = useRef<GameViewFrame | null>(null);
  const followerRef = useRef<StateFollower | null>(null);
  // What the feed's state slot was last given; null once the feed went
  // offline, since the game source then writes its own note there.
  const lastStateRef = useRef<string | null>(null);

  // Lazy state, not useMemo: the show's startShow depends on the bridge, so
  // it must never be rebuilt.
  const [{ bridge, appendActivity, setPick }] = useState(() => {
    // Read at the call, not from the rendered state, so a pick made before
    // the disabled select renders is refused too.
    const setPick = (next: GameId): boolean => {
      const state = controllerRef.current?.getState();
      if (state && taskBusy(state)) return false;
      gameRef.current = next;
      setGameState(next);
      return true;
    };
    const append = (entry: GameActivity) => {
      seqRef.current += 1;
      const next: GameActivityEntry = {
        seq: seqRef.current,
        at: Date.now(),
        activity: entry,
      };
      setActivity((current) => [next, ...current].slice(0, MAX_ACTIVITY));
    };
    const lines = createLineReports({
      line: (id, state) => clientRef.current?.sendLine(id, state),
      show: (running) => clientRef.current?.setShow(running),
      floor: (busy) => clientRef.current?.setFloor(busy),
    });
    const stableBridge: GameBridge = {
      subscribe(listener) {
        const listeners = listenersRef.current;
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      isConnected: () => connectedRef.current,
      report: append,
      lines,
      picked: () => gameRef.current,
      adopt(pick) {
        const next = showGame(pick, viewRef.current);
        return setPick(next) ? next : pick;
      },
    };
    return {
      bridge: stableBridge,
      appendActivity: append,
      setPick,
    };
  });

  const noteState = useCallback(
    (text: string, options?: { force?: boolean }) => {
      if (text === lastStateRef.current && !options?.force) return;
      lastStateRef.current = text;
      const event: GameFeedEvent = {
        kind: "message",
        message: { type: "context", key: GAME_CONTEXT_KEY, text },
      };
      // A copy: a listener may unsubscribe while being called.
      for (const listener of [...listenersRef.current]) listener(event);
    },
    [],
  );

  const followState = useCallback((follower: StateFollower | null) => {
    followerRef.current = follower;
  }, []);

  useEffect(() => {
    const listeners = listenersRef.current;
    const fan = (event: GameFeedEvent) => {
      // A copy: a listener may unsubscribe while being called.
      for (const listener of [...listeners]) listener(event);
    };

    const controller = createGameTaskController({
      client: createGameTaskClient({ baseUrl: GAME_BASE_URL }),
      pollMs: TASK_POLL_MS,
      onChange: setTask,
    });
    const client = createGameClient({
      url: GAME_EVENTS_URL,
      onStatus: (next) => {
        const wasConnected = connectedRef.current;
        connectedRef.current = next === "connected";
        setStatus(next);
        controller.setConnected(next === "connected");
        if (next !== "connected") {
          viewRef.current = null;
          setView(null);
        }
        // In this same call, so the adapter replaces the live state before
        // the scripted fallback, which reads isConnected(), can emit.
        if (wasConnected && next !== "connected") {
          lastStateRef.current = null;
          fan({ kind: "offline" });
        }
      },
      onMessage: (message) => {
        appendActivity({ kind: "message", message });
        if (message.type === "context") lastStateRef.current = message.text;
        fan({ kind: "message", message });
        if (message.type !== "context") return;
        const note = followerRef.current?.(viewRef.current) ?? null;
        if (note !== null) noteState(note);
      },
      onView: (frame) => {
        viewRef.current = frame;
        setView(frame);
      },
      onRejected: (reason) => {
        appendActivity({ kind: "rejected", reason });
      },
    });
    controllerRef.current = controller;
    clientRef.current = client;
    // A remount (Fast Refresh) keeps the toggle, so the new client follows it.
    if (enabledRef.current) client.connect();

    return () => {
      // Disconnect first, so the controller still hears the drop.
      client.disconnect();
      controller.dispose();
      if (clientRef.current === client) clientRef.current = null;
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [appendActivity, noteState]);

  const setEnabled = useCallback((next: boolean) => {
    enabledRef.current = next;
    setEnabledState(next);
    if (next) clientRef.current?.connect();
    else clientRef.current?.disconnect();
  }, []);

  // The controller holds every guard (connection, discovery, pending). The
  // pick is read from its ref, so a Start right after the show adopts a game
  // sends that game.
  const start = useCallback(
    (round?: number) => {
      controllerRef.current?.start(
        startRequestOf(gameRef.current, settings, round),
      );
    },
    [settings],
  );

  const setSettings = useCallback(
    <K extends GameId>(id: K, next: GameSettings[K]) => {
      setSettingsState((current) => ({ ...current, [id]: next }));
    },
    [],
  );

  const cancelTask = useCallback(() => {
    controllerRef.current?.cancel();
  }, []);

  return {
    enabled,
    setEnabled,
    status,
    task,
    view,
    activity,
    game,
    setGame: setPick,
    settings,
    setSettings,
    start,
    cancelTask,
    noteState,
    followState,
    bridge,
  };
}
