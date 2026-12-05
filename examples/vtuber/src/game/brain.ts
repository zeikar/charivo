// The game's brain: the A2A task lifecycle, one Minesweeper board per task.
// It owns the process's one outbox and hands it to every match; the server
// owns the sockets and passes each frame the outbox sends to `send`.
import {
  A2A_METHOD_CANCEL_TASK,
  A2A_METHOD_GET_TASK,
  A2A_METHOD_SEND_MESSAGE,
  A2A_RPC_PATH,
  A2A_TASK_NOT_CANCELABLE,
  A2A_TASK_NOT_FOUND,
  A2A_VERSION,
  A2A_VERSION_NOT_SUPPORTED,
  JSONRPC_INVALID_PARAMS,
  JSONRPC_INVALID_REQUEST,
  JSONRPC_METHOD_NOT_FOUND,
  JSONRPC_PARSE_ERROR,
  isTerminalTaskState,
  parseMessage,
  parseRpcRequest,
  rpcError,
  rpcResult,
  dataOfMessage,
  textOfMessage,
} from "./a2a.ts";
import type {
  A2AMessage,
  A2ATask,
  A2ATaskState,
  AgentCard,
  JsonRpcId,
  JsonRpcResponse,
} from "./a2a.ts";
import type { Difficulty } from "./minesweeper/board.ts";
import { createMatch } from "./match.ts";
import type { Match, MatchResult, MatchSeat } from "./match.ts";
import { createOutbox } from "./outbox.ts";
import type { LineState, OutboxTiming } from "./outbox.ts";
import { parsePlayStyle } from "./play-style.ts";
import type { PlayStyle } from "./play-style.ts";

const MAX_TASKS = 20;
const START_COMMAND = /^start board (beginner|intermediate)$/;
const START_HINT =
  'Say "start board beginner" or "start board intermediate" with one play-style data part.';

export interface GameBrainOptions {
  now: () => number;
  newTaskId: () => string;
  /** The seed for each new board. */
  newSeed: () => number;
  /** The player for one board, built from the play style that started it. */
  createSeat: (style: PlayStyle) => MatchSeat;
  /** Receives every serialized frame the outbox sends. */
  send: (raw: string) => void;
  timing?: Partial<OutboxTiming>;
  /** The show that owns the line waits now, or null with no show; see the outbox's `listener`. */
  listener?: () => unknown;
}

export interface GameBrain {
  handleRpc(raw: string, version: string | undefined): JsonRpcResponse;
  agentCard(baseUrl: string): AgentCard;
  /** The last board frame sent, serialized, for a socket that connects later. */
  lastBoard(): string | null;
  /** A show's report on one of the game's lines; see the outbox's `line`. */
  line(id: string, state: LineState, from: unknown): void;
  /** Ends every wait the owner holds, as when its show stops or its socket closes. */
  release(owner: unknown): void;
  /** Stops the running board and every outbox timer. */
  close(): void;
}

function resultLine(difficulty: Difficulty, result: MatchResult): string {
  const seconds = Math.round(result.durationMs / 1000);
  const guesses = `${result.guesses} ${result.guesses === 1 ? "guess" : "guesses"}`;
  return result.outcome === "won"
    ? `Won the ${difficulty} board in ${seconds} s with ${guesses}`
    : `Hit a mine on the ${difficulty} board after ${seconds} s and ${guesses}`;
}

export function createGameBrain(options: GameBrainOptions): GameBrain {
  // Insertion order is age order; eviction walks it from the oldest.
  const tasks = new Map<string, A2ATask>();
  let running: { task: A2ATask; match: Match } | undefined;
  let messageCounter = 0;
  let notifyCounter = 0;
  // Notify ids carry the board's task id, for correlation in the panel.
  let boardTaskId = "none";
  // One outbox for the process, so its spoken gaps carry across boards.
  const outbox = createOutbox({
    send: options.send,
    now: options.now,
    newId: () => `${boardTaskId}:${++notifyCounter}`,
    timing: options.timing,
    listener: options.listener,
  });

  function agentMessage(task: A2ATask, text: string): A2AMessage {
    messageCounter += 1;
    return {
      messageId: `${task.id}:m${messageCounter}`,
      role: "ROLE_AGENT",
      parts: [{ text }],
      contextId: task.contextId,
      taskId: task.id,
    };
  }

  function setStatus(task: A2ATask, state: A2ATaskState, text: string) {
    task.status = {
      state,
      message: agentMessage(task, text),
      timestamp: new Date(options.now()).toISOString(),
    };
  }

  function remember(task: A2ATask) {
    tasks.set(task.id, task);
    for (const [id, held] of tasks) {
      if (tasks.size <= MAX_TASKS) break;
      if (isTerminalTaskState(held.status.state)) tasks.delete(id);
    }
  }

  /** A task that no request can reach until it is remembered. */
  function buildTask(state: A2ATaskState, text: string): A2ATask {
    const id = options.newTaskId();
    const task: A2ATask = {
      id,
      contextId: id,
      status: { state },
    };
    setStatus(task, state, text);
    return task;
  }

  function newTask(state: A2ATaskState, text: string): A2ATask {
    const task = buildTask(state, text);
    remember(task);
    return task;
  }

  function reject(id: JsonRpcId, text: string) {
    return rpcResult(id, { task: newTask("TASK_STATE_REJECTED", text) });
  }

  function startBoard(difficulty: Difficulty, style: PlayStyle): A2ATask {
    // Remembered only once the match is built, so a throwing seat leaves no
    // working task behind.
    const task = buildTask(
      "TASK_STATE_WORKING",
      `Board started: ${difficulty}`,
    );
    const match = createMatch({
      difficulty,
      seed: options.newSeed(),
      style,
      seat: options.createSeat(style),
      outbox,
      now: options.now,
      onProgress: (line) => setStatus(task, "TASK_STATE_WORKING", line),
      onEnd: (result) => {
        running = undefined;
        setStatus(
          task,
          "TASK_STATE_COMPLETED",
          result.outcome === "won" ? "Board won" : "Board lost",
        );
        task.artifacts = [
          {
            artifactId: `${task.id}:result`,
            name: "board-result",
            parts: [
              { text: resultLine(difficulty, result) },
              {
                data: {
                  outcome: result.outcome,
                  durationMs: result.durationMs,
                  guesses: result.guesses,
                  llmCalls: result.llmCalls,
                  playerTokens: result.playerTokens,
                },
              },
            ],
          },
        ];
      },
    });
    // A held line about the previous board must not reach this one.
    outbox.reset();
    remember(task);
    boardTaskId = task.id;
    running = { task, match };
    match.start().catch(() => {
      // The error is never logged: it may carry a player's provider text.
      console.error("A board stopped on an unexpected fault");
      if (running?.task !== task) return;
      running = undefined;
      match.cancel();
      setStatus(task, "TASK_STATE_CANCELED", "Board stopped on a game fault");
    });
    return task;
  }

  function sendMessage(id: JsonRpcId, params: Record<string, unknown>) {
    const message = parseMessage(params.message);
    if (!message || message.role !== "ROLE_USER") {
      return rpcError(
        id,
        JSONRPC_INVALID_PARAMS,
        "message must be a ROLE_USER message",
      );
    }
    const text = textOfMessage(message).trim().toLowerCase();
    const command = START_COMMAND.exec(text);
    if (!command) return reject(id, `Unrecognised command. ${START_HINT}`);
    const data = dataOfMessage(message);
    if (data.length !== 1) {
      return reject(
        id,
        `"start board" needs exactly one play-style data part. ${START_HINT}`,
      );
    }
    const style = parsePlayStyle(data[0]);
    if (!style.success) {
      return reject(
        id,
        `"start board" has a malformed play-style data part: ${style.reason}`,
      );
    }
    if (running !== undefined) {
      return reject(id, "A board is already running. Cancel it first.");
    }
    const task = startBoard(command[1] as Difficulty, style.style);
    return rpcResult(id, { task });
  }

  function taskIdParam(params: Record<string, unknown>): string | undefined {
    return typeof params.id === "string" && params.id.length > 0
      ? params.id
      : undefined;
  }

  return {
    handleRpc(raw, version) {
      if (version !== A2A_VERSION) {
        return rpcError(
          null,
          A2A_VERSION_NOT_SUPPORTED,
          `Only A2A-Version ${A2A_VERSION} is supported`,
        );
      }
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return rpcError(null, JSONRPC_PARSE_ERROR, "Invalid JSON");
      }
      const parsed = parseRpcRequest(json);
      if (!parsed.success) {
        return rpcError(null, JSONRPC_INVALID_REQUEST, parsed.reason);
      }
      const { id, method, params } = parsed.request;

      if (method === A2A_METHOD_SEND_MESSAGE) {
        if (!params)
          return rpcError(id, JSONRPC_INVALID_PARAMS, "params are required");
        return sendMessage(id, params);
      }
      if (method === A2A_METHOD_GET_TASK || method === A2A_METHOD_CANCEL_TASK) {
        const taskId = params ? taskIdParam(params) : undefined;
        if (taskId === undefined) {
          return rpcError(
            id,
            JSONRPC_INVALID_PARAMS,
            "params.id must be a task id",
          );
        }
        const task = tasks.get(taskId);
        if (!task) return rpcError(id, A2A_TASK_NOT_FOUND, "Task not found");
        if (method === A2A_METHOD_GET_TASK) return rpcResult(id, task);
        if (isTerminalTaskState(task.status.state)) {
          return rpcError(
            id,
            A2A_TASK_NOT_CANCELABLE,
            "Task is already finished",
          );
        }
        if (running?.task === task) {
          running.match.cancel();
          running = undefined;
        }
        setStatus(task, "TASK_STATE_CANCELED", "Board canceled");
        return rpcResult(id, task);
      }
      return rpcError(id, JSONRPC_METHOD_NOT_FOUND, `Unknown method ${method}`);
    },

    agentCard(baseUrl) {
      return {
        name: "Minesweeper",
        description:
          "Plays one Minesweeper board per task: a solver opens the certain cells and the play style decides the forced guesses.",
        version: "0.1.0",
        supportedInterfaces: [
          {
            url: `${baseUrl}${A2A_RPC_PATH}`,
            protocolBinding: "JSONRPC",
            protocolVersion: A2A_VERSION,
          },
        ],
        capabilities: { streaming: false },
        defaultInputModes: ["text/plain"],
        defaultOutputModes: ["text/plain"],
        skills: [
          {
            id: "play-board",
            name: "Play a board",
            description: `Plays one Minesweeper board to a win or a loss. ${START_HINT}`,
            tags: ["game"],
          },
        ],
      };
    },

    lastBoard() {
      return outbox.lastBoard();
    },

    line(id, state, from) {
      outbox.line(id, state, from);
    },

    release(owner) {
      outbox.release(owner);
    },

    close() {
      running?.match.cancel();
      running = undefined;
      // Also ends the last end line's wait and clears every outbox timer.
      outbox.close();
    },
  };
}
