// Holds the show's one game task and every guard around it: discovery per
// connection, one mutation (Start or Cancel) at a time, and polling that never
// overlaps itself or a mutation. One generation counter, bumped by every
// connection change, mutation and dispose, makes a late discovery or poll
// from an earlier generation change nothing.
import {
  A2A_TASK_NOT_FOUND,
  isTerminalTaskState,
  textOfMessage,
} from "../../game/a2a";
import type { A2ATask } from "../../game/a2a";
import {
  GameTaskError,
  type BoardStartRequest,
  type GameTaskClient,
} from "./game-task-client";

export interface GameTaskControllerState {
  agentName: string | null;
  task: A2ATask | null;
  /** A Start or Cancel is in flight. */
  pending: boolean;
  canStart: boolean;
  canCancel: boolean;
  /** The latest failure or rejection, for the operator. */
  notice: string | null;
}

export interface GameTaskControllerOptions {
  client: GameTaskClient;
  pollMs: number;
  onChange(state: GameTaskControllerState): void;
}

export interface GameTaskController {
  getState(): GameTaskControllerState;
  /** Pass every connection change; a repeat of the current value is ignored. */
  setConnected(connected: boolean): void;
  start(request: BoardStartRequest): void;
  cancel(): void;
  dispose(): void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isLive(task: A2ATask | null): task is A2ATask {
  return task !== null && !isTerminalTaskState(task.status.state);
}

export function createGameTaskController({
  client,
  pollMs,
  onChange,
}: GameTaskControllerOptions): GameTaskController {
  let generation = 0;
  let disposed = false;
  let connected = false;
  // Discovery succeeded on the current connection.
  let ready = false;
  let pending = false;
  let agentName: string | null = null;
  let task: A2ATask | null = null;
  let notice: string | null = null;
  // The notice came from a poll or an unreachable game, so the next successful
  // poll shows the game is answering again and clears it.
  let noticeClearsOnPoll = false;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  // A getTask is out, possibly from an earlier generation; it re-arms the
  // timer when it settles, so a second one is never sent beside it.
  let pollInFlight = false;

  function canStart(): boolean {
    return connected && ready && !pending;
  }

  function canCancel(): boolean {
    return connected && ready && !pending && isLive(task);
  }

  function getState(): GameTaskControllerState {
    return {
      agentName,
      task,
      pending,
      canStart: canStart(),
      canCancel: canCancel(),
      notice,
    };
  }

  function emit() {
    if (!disposed) onChange(getState());
  }

  function setNotice(text: string | null, clearsOnPoll = false) {
    notice = text;
    noticeClearsOnPoll = clearsOnPoll;
  }

  function applyFailure(error: unknown, fromPoll: boolean) {
    const code = error instanceof GameTaskError ? error.code : undefined;
    // No JSON-RPC code: the game was unreachable or answered garbage.
    setNotice(errorMessage(error), fromPoll || code === undefined);
    if (code === A2A_TASK_NOT_FOUND) task = null;
  }

  function clearPoll() {
    clearTimeout(pollTimer);
    pollTimer = undefined;
  }

  function armPoll() {
    clearPoll();
    if (disposed || !connected || pending || !isLive(task) || pollInFlight) {
      return;
    }
    pollTimer = setTimeout(poll, pollMs);
  }

  function poll() {
    pollTimer = undefined;
    if (!isLive(task)) return;
    const polled = generation;
    pollInFlight = true;
    client.getTask(task.id).then(
      (next) => {
        pollInFlight = false;
        if (polled === generation) {
          task = next;
          if (noticeClearsOnPoll) setNotice(null);
          emit();
        }
        armPoll();
      },
      (error: unknown) => {
        pollInFlight = false;
        if (polled === generation) {
          applyFailure(error, true);
          emit();
        }
        armPoll();
      },
    );
  }

  function discover() {
    const discovered = generation;
    client.discover().then(
      (card) => {
        if (discovered !== generation) return;
        ready = true;
        agentName = card.name;
        setNotice(null);
        emit();
      },
      (error: unknown) => {
        if (discovered !== generation) return;
        setNotice(`Game discovery failed: ${errorMessage(error)}`);
        emit();
      },
    );
  }

  /** Claims `pending` synchronously and pauses polling until `request` settles. */
  function mutate(request: Promise<A2ATask>, apply: (result: A2ATask) => void) {
    request.then(
      (result) => {
        if (disposed) return;
        pending = false;
        apply(result);
        armPoll();
        emit();
      },
      (error: unknown) => {
        if (disposed) return;
        pending = false;
        applyFailure(error, false);
        armPoll();
        emit();
      },
    );
  }

  function beginMutation() {
    pending = true;
    generation += 1;
    setNotice(null);
    clearPoll();
    emit();
  }

  return {
    getState,

    setConnected(next) {
      if (disposed || next === connected) return;
      generation += 1;
      connected = next;
      ready = false;
      agentName = null;
      if (next) {
        discover();
        armPoll();
      } else {
        clearPoll();
      }
      emit();
    },

    start(request) {
      if (disposed || !canStart()) return;
      beginMutation();
      mutate(client.startBoard(request), (result) => {
        if (result.status.state === "TASK_STATE_REJECTED") {
          const reason = result.status.message
            ? textOfMessage(result.status.message)
            : "";
          setNotice(reason || "The game rejected the request.");
          if (isLive(task)) return;
        }
        task = result;
      });
    },

    cancel() {
      if (disposed || !canCancel() || !task) return;
      beginMutation();
      mutate(client.cancelTask(task.id), (result) => {
        task = result;
      });
    },

    dispose() {
      disposed = true;
      generation += 1;
      clearPoll();
    },
  };
}
