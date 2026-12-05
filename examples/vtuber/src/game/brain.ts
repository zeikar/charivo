// The game's brain: the A2A task lifecycle, one game per task, played by the
// game module that claims the start command. It owns the process's one outbox
// and hands it to every run; the server owns the sockets and passes each frame
// the outbox sends to `send`.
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
  AgentSkill,
  JsonRpcId,
  JsonRpcResponse,
} from "./a2a.ts";
import { createOutbox } from "./outbox.ts";
import type { LineState, Outbox, OutboxTiming } from "./outbox.ts";

const MAX_TASKS = 20;

/** One game a task can run. */
export interface GameModule {
  /** The game's name, joined into the Agent Card's. */
  name: string;
  /** What one task plays, capitalised ("Board"), for the brain's status texts. */
  noun: string;
  skill: AgentSkill;
  /** How to start this game, offered when no module claims a command. */
  hint: string;
  /**
   * Null when the command is not this game's, a reason when it is but cannot
   * start, or the started status text and the run it starts.
   */
  command(text: string, data: unknown[]): GameCommand | null;
}

export type GameCommand =
  | { reject: string }
  | { started: string; begin: (context: GameRunContext) => GameRun };

export interface GameRun {
  /** Plays the game; settles when it ends or is canceled. */
  start(): Promise<void>;
  /** Stops a run that has not ended; does nothing after the end. */
  cancel(): void;
}

export interface GameRunContext {
  seed: number;
  outbox: Outbox;
  now: () => number;
  /** A one-line progress summary for the task's status. */
  onProgress: (line: string) => void;
  /** Called once, when the game ends on its own. */
  onEnd: (end: {
    status: string;
    artifact: { name: string; text: string; data: Record<string, unknown> };
  }) => void;
}

export interface GameBrainOptions {
  now: () => number;
  newTaskId: () => string;
  /** The seed for each new task. */
  newSeed: () => number;
  /** Offered each start command in order; the first to claim it runs it. */
  games: GameModule[];
  /** Receives every serialized frame the outbox sends. */
  send: (raw: string) => void;
  timing?: Partial<OutboxTiming>;
  /** The show that owns the line waits now, or null with no show; see the outbox's `listener`. */
  listener?: () => unknown;
}

export interface GameBrain {
  handleRpc(raw: string, version: string | undefined): JsonRpcResponse;
  agentCard(baseUrl: string): AgentCard;
  /** The last view frame sent, serialized, for a socket that connects later. */
  lastView(): string | null;
  /** A show's report on one of the game's lines; see the outbox's `line`. */
  line(id: string, state: LineState, from: unknown): void;
  /** A show's report of its floor; see the outbox's `floor`. */
  floor(busy: boolean, from: unknown): void;
  /** Ends every wait the owner holds, as when its show stops or its socket closes. */
  release(owner: unknown): void;
  /** Stops the running board and every outbox timer. */
  close(): void;
}

export function createGameBrain(options: GameBrainOptions): GameBrain {
  // Insertion order is age order; eviction walks it from the oldest.
  const tasks = new Map<string, A2ATask>();
  let running: { task: A2ATask; run: GameRun; game: GameModule } | undefined;
  // Every task that ever worked was started by a module; its noun words the
  // cancel text, even for a task left working by `close()`.
  const nouns = new WeakMap<A2ATask, string>();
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

  function startRun(
    game: GameModule,
    started: string,
    begin: (context: GameRunContext) => GameRun,
  ): A2ATask {
    // Remembered only once the run is built, so a throwing `begin` leaves no
    // working task behind.
    const task = buildTask("TASK_STATE_WORKING", started);
    const run = begin({
      seed: options.newSeed(),
      outbox,
      now: options.now,
      onProgress: (line) => {
        // Progress after a cancel must not set the canceled task working again.
        if (running?.task === task) setStatus(task, "TASK_STATE_WORKING", line);
      },
      onEnd: ({ status, artifact }) => {
        // A run that ends after its cancel, or twice, must not touch the task
        // again or clear a newer run.
        if (running?.task !== task) return;
        running = undefined;
        setStatus(task, "TASK_STATE_COMPLETED", status);
        task.artifacts = [
          {
            artifactId: `${task.id}:result`,
            name: artifact.name,
            parts: [{ text: artifact.text }, { data: artifact.data }],
          },
        ];
      },
    });
    // A held line about the previous task must not reach this one.
    outbox.reset();
    remember(task);
    boardTaskId = task.id;
    nouns.set(task, game.noun);
    running = { task, run, game };
    run.start().catch(() => {
      // The error is never logged: it may carry a player's provider text.
      console.error(
        `A ${game.noun.toLowerCase()} stopped on an unexpected fault`,
      );
      if (running?.task !== task) return;
      running = undefined;
      run.cancel();
      setStatus(
        task,
        "TASK_STATE_CANCELED",
        `${game.noun} stopped on a game fault`,
      );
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
    const data = dataOfMessage(message);
    for (const game of options.games) {
      const command = game.command(text, data);
      if (command === null) continue;
      if ("reject" in command) return reject(id, command.reject);
      if (running !== undefined) {
        return reject(
          id,
          `A ${running.game.noun.toLowerCase()} is already running. Cancel it first.`,
        );
      }
      const task = startRun(game, command.started, command.begin);
      return rpcResult(id, { task });
    }
    const hints = options.games.map((game) => game.hint).join(" ");
    return reject(id, `Unrecognised command. ${hints}`);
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
          running.run.cancel();
          running = undefined;
        }
        setStatus(task, "TASK_STATE_CANCELED", `${nouns.get(task)} canceled`);
        return rpcResult(id, task);
      }
      return rpcError(id, JSONRPC_METHOD_NOT_FOUND, `Unknown method ${method}`);
    },

    agentCard(baseUrl) {
      return {
        name: options.games.map((game) => game.name).join(" and "),
        description: `Plays one game per task, one task at a time; the start command picks the game: ${options.games.map((game) => game.name).join(" or ")}.`,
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
        skills: options.games.map((game) => game.skill),
      };
    },

    lastView() {
      return outbox.lastView();
    },

    line(id, state, from) {
      outbox.line(id, state, from);
    },

    floor(busy, from) {
      outbox.floor(busy, from);
    },

    release(owner) {
      outbox.release(owner);
    },

    close() {
      running?.run.cancel();
      running = undefined;
      // Also ends the last end line's wait and clears every outbox timer.
      outbox.close();
    },
  };
}
