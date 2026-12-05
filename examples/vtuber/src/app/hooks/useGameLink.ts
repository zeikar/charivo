"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type {
  GameFeed,
  GameFeedEvent,
  GameSourceReport,
} from "../../adapters/charivo-game-source";
import type { Difficulty } from "../../game/minesweeper/board";
import { GAME_EVENTS_PATH, GAME_HOST, GAME_PORT } from "../../game/protocol";
import type { GameBoardFrame, GameMessage } from "../../game/protocol";
import { HARU_PLAY_STYLE } from "../lib/character";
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
}

export interface GameLink {
  enabled: boolean;
  setEnabled(enabled: boolean): void;
  status: GameClientStatus;
  task: GameTaskControllerState;
  /** The latest board while connected; it bypasses the feed and the activity. */
  board: GameBoardFrame | null;
  /** Newest first, capped. */
  activity: GameActivityEntry[];
  /** The difficulty the next Start board uses. */
  difficulty: Difficulty;
  setDifficulty(difficulty: Difficulty): void;
  /** Starts a board at `difficulty` with Haru's play style. */
  startBoard(): void;
  cancelTask(): void;
  bridge: GameBridge;
}

export function useGameLink(): GameLink {
  const [enabled, setEnabledState] = useState(false);
  const [status, setStatus] = useState<GameClientStatus>("off");
  const [task, setTask] = useState<GameTaskControllerState>(INITIAL_TASK_STATE);
  const [board, setBoard] = useState<GameBoardFrame | null>(null);
  const [difficulty, setDifficulty] = useState<Difficulty>("intermediate");
  const [activity, setActivity] = useState<GameActivityEntry[]>([]);

  const enabledRef = useRef(false);
  const clientRef = useRef<GameClient | null>(null);
  const controllerRef = useRef<GameTaskController | null>(null);
  // Lives as long as the hook, so a show's subscription outlives a replaced
  // client.
  const listenersRef = useRef(new Set<(event: GameFeedEvent) => void>());
  const connectedRef = useRef(false);
  const seqRef = useRef(0);

  // Lazy state, not useMemo: the show's startShow depends on the bridge, so
  // it must never be rebuilt.
  const [{ bridge, appendActivity }] = useState(() => {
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
    };
    return { bridge: stableBridge, appendActivity: append };
  });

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
        if (next !== "connected") setBoard(null);
        // In this same call, so the adapter replaces the live state before
        // the scripted fallback, which reads isConnected(), can emit.
        if (wasConnected && next !== "connected") fan({ kind: "offline" });
      },
      onMessage: (message) => {
        appendActivity({ kind: "message", message });
        fan({ kind: "message", message });
      },
      onBoard: setBoard,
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
  }, [appendActivity]);

  const setEnabled = useCallback((next: boolean) => {
    enabledRef.current = next;
    setEnabledState(next);
    if (next) clientRef.current?.connect();
    else clientRef.current?.disconnect();
  }, []);

  // The controller holds every guard (connection, discovery, pending).
  const startBoard = useCallback(() => {
    controllerRef.current?.start({ difficulty, playStyle: HARU_PLAY_STYLE });
  }, [difficulty]);

  const cancelTask = useCallback(() => {
    controllerRef.current?.cancel();
  }, []);

  return {
    enabled,
    setEnabled,
    status,
    task,
    board,
    activity,
    difficulty,
    setDifficulty,
    startBoard,
    cancelTask,
    bridge,
  };
}
