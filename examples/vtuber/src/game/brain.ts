// The mock game's brain: the A2A task lifecycle over the fake game. It owns no
// timers and no sockets; the server calls tick() on its own interval and
// broadcasts what tick() returns.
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
import { GAME_CONTEXT_KEY } from "./protocol.ts";
import type { GameMessage } from "./protocol.ts";
import { createGameSim } from "./sim.ts";

const MAX_TASKS = 20;
const START_COMMAND = /^start level ([1-3])$/;

export interface GameBrainOptions {
  now: () => number;
  newTaskId: () => string;
  /** Called for a message sent outside tick(), before handleRpc returns. */
  onMessage: (message: GameMessage) => void;
}

export interface GameBrain {
  handleRpc(raw: string, version: string | undefined): JsonRpcResponse;
  tick(): GameMessage[];
  agentCard(baseUrl: string): AgentCard;
}

export function createGameBrain(options: GameBrainOptions): GameBrain {
  const sim = createGameSim();
  // Insertion order is age order; eviction walks it from the oldest.
  const tasks = new Map<string, A2ATask>();
  let workingTaskId: string | undefined;
  let messageCounter = 0;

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

  function newTask(state: A2ATaskState, text: string): A2ATask {
    const id = options.newTaskId();
    const task: A2ATask = {
      id,
      contextId: id,
      status: { state },
    };
    setStatus(task, state, text);
    remember(task);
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
    const match = START_COMMAND.exec(text);
    if (!match) {
      const task = newTask(
        "TASK_STATE_REJECTED",
        'Unrecognised command. Say "start level 1", "start level 2", or "start level 3".',
      );
      return rpcResult(id, { task });
    }
    if (workingTaskId !== undefined) {
      const task = newTask(
        "TASK_STATE_REJECTED",
        "A level is already running. Cancel it first.",
      );
      return rpcResult(id, { task });
    }
    const level = Number(match[1]);
    sim.start(level);
    const task = newTask("TASK_STATE_WORKING", `Level ${level} started`);
    workingTaskId = task.id;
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
        sim.stop();
        workingTaskId = undefined;
        // The socket stays open after a cancel, so without this the show
        // would keep the last live beat as the game's current state.
        options.onMessage({
          type: "context",
          key: GAME_CONTEXT_KEY,
          text: "The level was canceled. No level is running.",
        });
        setStatus(task, "TASK_STATE_CANCELED", "Level canceled");
        return rpcResult(id, task);
      }
      return rpcError(id, JSONRPC_METHOD_NOT_FOUND, `Unknown method ${method}`);
    },

    tick() {
      const task =
        workingTaskId === undefined ? undefined : tasks.get(workingTaskId);
      if (!task || !sim.isRunning()) return [];
      const beat = sim.step();
      const messages: GameMessage[] = [
        { type: "context", key: GAME_CONTEXT_KEY, text: beat.stateText },
      ];
      if (beat.notification) {
        messages.push({
          type: "notify",
          id: `${task.id}:${beat.progress.index}`,
          sentAt: options.now(),
          ...beat.notification,
        });
      }
      if (beat.progress.finished) {
        workingTaskId = undefined;
        const result = beat.notification?.text ?? "Level finished";
        setStatus(task, "TASK_STATE_COMPLETED", beat.progress.summary);
        task.artifacts = [
          {
            artifactId: `${task.id}:result`,
            name: "level-result",
            parts: [{ text: result }],
          },
        ];
      } else {
        setStatus(task, "TASK_STATE_WORKING", beat.progress.summary);
      }
      return messages;
    },

    agentCard(baseUrl) {
      return {
        name: "Mock game",
        description:
          "A deterministic fake game that plays one scripted level at a time.",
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
            id: "play-level",
            name: "Play a level",
            description:
              'Plays one scripted level. Say "start level 1", 2, or 3.',
            tags: ["game"],
          },
        ],
      };
    },
  };
}
