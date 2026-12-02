// The browser end of the game's control plane: the Agent Card and the three
// A2A-shaped JSON-RPC methods the show uses. Every failure, from the network
// to a malformed result, rejects with a GameTaskError.
import {
  A2A_AGENT_CARD_PATH,
  A2A_METHOD_CANCEL_TASK,
  A2A_METHOD_GET_TASK,
  A2A_METHOD_SEND_MESSAGE,
  A2A_RPC_PATH,
  A2A_VERSION,
  parseAgentCard,
  parseTask,
} from "../../game/a2a";
import type { A2APart, A2ATask, AgentCard } from "../../game/a2a";
import type { Difficulty } from "../../game/minesweeper/board";
import type { PlayStyle } from "../../game/play-style";

export class GameTaskError extends Error {
  /** The JSON-RPC error code, when the game answered with one. */
  readonly code: number | undefined;

  constructor(message: string, code?: number) {
    super(message);
    this.name = "GameTaskError";
    this.code = code;
  }
}

export interface GameTaskClientOptions {
  /** The game's origin, e.g. `http://127.0.0.1:3003`. */
  baseUrl: string;
  fetch?: typeof globalThis.fetch;
}

export interface BoardStartRequest {
  difficulty: Difficulty;
  playStyle: PlayStyle;
}

export interface GameTaskClient {
  discover(): Promise<AgentCard>;
  startLevel(level: number): Promise<A2ATask>;
  startBoard(request: BoardStartRequest): Promise<A2ATask>;
  getTask(id: string): Promise<A2ATask>;
  cancelTask(id: string): Promise<A2ATask>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function createGameTaskClient({
  baseUrl,
  fetch: fetchImpl = globalThis.fetch,
}: GameTaskClientOptions): GameTaskClient {
  let nextRequestId = 1;

  async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(url, init);
    } catch (error) {
      throw new GameTaskError(`Game unreachable: ${errorMessage(error)}`);
    }
    if (!response.ok) {
      throw new GameTaskError(`Game answered HTTP ${response.status}`);
    }
    try {
      return await response.json();
    } catch {
      throw new GameTaskError("Game answered with a body that is not JSON");
    }
  }

  async function rpc(
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const body = await fetchJson(`${baseUrl}${A2A_RPC_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "A2A-Version": A2A_VERSION,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextRequestId++,
        method,
        params,
      }),
    });
    if (!isRecord(body)) {
      throw new GameTaskError("Game answered with a malformed response");
    }
    if (isRecord(body.error)) {
      const { code, message } = body.error;
      throw new GameTaskError(
        typeof message === "string" ? message : "Game answered with an error",
        typeof code === "number" ? code : undefined,
      );
    }
    if (!("result" in body)) {
      throw new GameTaskError("Game answered with no result");
    }
    return body.result;
  }

  async function sendMessage(parts: A2APart[]): Promise<A2ATask> {
    const result = await rpc(A2A_METHOD_SEND_MESSAGE, {
      message: {
        messageId: crypto.randomUUID(),
        role: "ROLE_USER",
        parts,
      },
      configuration: { returnImmediately: true },
    });
    return toTask(isRecord(result) ? result.task : undefined);
  }

  function toTask(raw: unknown): A2ATask {
    const parsed = parseTask(raw);
    if (!parsed.success) {
      throw new GameTaskError(
        `Game answered with a bad task: ${parsed.reason}`,
      );
    }
    return parsed.task;
  }

  return {
    async discover() {
      const parsed = parseAgentCard(
        await fetchJson(`${baseUrl}${A2A_AGENT_CARD_PATH}`),
      );
      if (!parsed.success) {
        throw new GameTaskError(`Bad Agent Card: ${parsed.reason}`);
      }
      // parseAgentCard guarantees one JSONRPC interface at this version.
      const rpcInterface = parsed.card.supportedInterfaces.find(
        (item) =>
          item.protocolBinding === "JSONRPC" &&
          item.protocolVersion === A2A_VERSION,
      );
      // The show only ever posts to its own game, so a card naming another
      // origin is not that game's card.
      if (originOf(rpcInterface?.url ?? "") !== originOf(baseUrl)) {
        throw new GameTaskError(
          "Agent Card points its JSON-RPC interface at another origin",
        );
      }
      return parsed.card;
    },

    startLevel(level) {
      return sendMessage([{ text: `start level ${level}` }]);
    },

    startBoard({ difficulty, playStyle }) {
      return sendMessage([
        { text: `start board ${difficulty}` },
        { data: playStyle },
      ]);
    },

    async getTask(id) {
      return toTask(await rpc(A2A_METHOD_GET_TASK, { id }));
    },

    async cancelTask(id) {
      return toTask(await rpc(A2A_METHOD_CANCEL_TASK, { id }));
    },
  };
}
