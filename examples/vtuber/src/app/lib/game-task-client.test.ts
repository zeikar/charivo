import { describe, expect, it, vi } from "vitest";

import type { PlayStyle } from "../../game/play-style";
import { createGameTaskClient, GameTaskError } from "./game-task-client";

const BASE = "http://127.0.0.1:3003";

const card = {
  name: "Mock game",
  description: "A fake game",
  version: "0.1.0",
  supportedInterfaces: [
    {
      url: `${BASE}/a2a`,
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
    },
  ],
  capabilities: { streaming: false },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: [],
};

const playStyle: PlayStyle = {
  digest: "Plays carefully.",
  riskMargin: 0.05,
  hesitationMs: 2_500,
  flagMines: true,
  opening: "center",
};

const task = {
  id: "t1",
  contextId: "t1",
  status: { state: "TASK_STATE_WORKING" },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setup(...responses: Array<Response | Error>) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  for (const response of responses) {
    if (response instanceof Error) {
      fetch.mockRejectedValueOnce(response);
    } else {
      fetch.mockResolvedValueOnce(response);
    }
  }
  return { client: createGameTaskClient({ baseUrl: BASE, fetch }), fetch };
}

function rpcCall(fetch: ReturnType<typeof setup>["fetch"], index = 0) {
  const [url, init] = fetch.mock.calls[index] ?? [];
  return {
    url,
    init,
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)) as {
      jsonrpc: string;
      id: unknown;
      method: string;
      params: Record<string, unknown>;
    },
  };
}

async function rejection(promise: Promise<unknown>): Promise<GameTaskError> {
  const error = await promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(GameTaskError);
  return error as GameTaskError;
}

describe("createGameTaskClient", () => {
  it("discover() fetches and parses the Agent Card", async () => {
    const { client, fetch } = setup(json(card));
    const parsed = await client.discover();
    expect(parsed.name).toBe("Mock game");
    expect(fetch.mock.calls[0]?.[0]).toBe(
      `${BASE}/.well-known/agent-card.json`,
    );
  });

  it("discover() sends no A2A-Version header, so the card fetch needs no preflight", async () => {
    const { client, fetch } = setup(json(card));
    await client.discover();
    const init = fetch.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).has("A2A-Version")).toBe(false);
  });

  it("discover() rejects a card whose interface URL has another origin", async () => {
    const elsewhere = {
      ...card,
      supportedInterfaces: [
        { ...card.supportedInterfaces[0], url: "http://evil.test/a2a" },
      ],
    };
    const { client } = setup(json(elsewhere));
    const error = await rejection(client.discover());
    expect(error.message).toMatch(/origin/);
  });

  it("discover() rejects a card that does not parse", async () => {
    const { client } = setup(json({ name: "x" }));
    await rejection(client.discover());
  });

  it("startLevel() posts SendMessage and returns the parsed task", async () => {
    const { client, fetch } = setup(
      json({ jsonrpc: "2.0", id: 1, result: { task } }),
    );
    const started = await client.startLevel(2);
    expect(started).toEqual(task);

    const call = rpcCall(fetch);
    expect(call.url).toBe(`${BASE}/a2a`);
    expect(call.init?.method).toBe("POST");
    expect(call.headers.get("A2A-Version")).toBe("1.0");
    expect(call.headers.get("Content-Type")).toBe("application/json");
    expect(call.body.jsonrpc).toBe("2.0");
    expect(call.body.method).toBe("SendMessage");
    expect(call.body.params).toEqual({
      message: {
        messageId: expect.any(String),
        role: "ROLE_USER",
        parts: [{ text: "start level 2" }],
      },
      configuration: { returnImmediately: true },
    });
  });

  it("startBoard() posts SendMessage with the command and the play style", async () => {
    const { client, fetch } = setup(
      json({ jsonrpc: "2.0", id: 1, result: { task } }),
    );
    const started = await client.startBoard({
      difficulty: "intermediate",
      playStyle,
    });
    expect(started).toEqual(task);

    const call = rpcCall(fetch);
    expect(call.url).toBe(`${BASE}/a2a`);
    expect(call.headers.get("A2A-Version")).toBe("1.0");
    expect(call.body.method).toBe("SendMessage");
    expect(call.body.params).toEqual({
      message: {
        messageId: expect.any(String),
        role: "ROLE_USER",
        parts: [{ text: "start board intermediate" }, { data: playStyle }],
      },
      configuration: { returnImmediately: true },
    });
  });

  it("startBoard() rejects a malformed result with a GameTaskError", async () => {
    const { client } = setup(
      json({ jsonrpc: "2.0", id: 1, result: { task: { id: "t1" } } }),
      json({ jsonrpc: "2.0", id: 2, result: { nope: true } }),
    );
    await rejection(client.startBoard({ difficulty: "beginner", playStyle }));
    await rejection(client.startBoard({ difficulty: "beginner", playStyle }));
  });

  it("getTask() and cancelTask() post GetTask and CancelTask", async () => {
    const canceled = { ...task, status: { state: "TASK_STATE_CANCELED" } };
    const { client, fetch } = setup(
      json({ jsonrpc: "2.0", id: 1, result: task }),
      json({ jsonrpc: "2.0", id: 2, result: canceled }),
    );
    expect(await client.getTask("t1")).toEqual(task);
    expect(await client.cancelTask("t1")).toEqual(canceled);
    expect(rpcCall(fetch, 0).body).toMatchObject({
      method: "GetTask",
      params: { id: "t1" },
    });
    expect(rpcCall(fetch, 1).body).toMatchObject({
      method: "CancelTask",
      params: { id: "t1" },
    });
    expect(rpcCall(fetch, 1).headers.get("A2A-Version")).toBe("1.0");
  });

  it("rejects a JSON-RPC error with a GameTaskError carrying its code", async () => {
    const { client } = setup(
      json({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32001, message: "Task not found" },
      }),
    );
    const error = await rejection(client.getTask("gone"));
    expect(error.code).toBe(-32001);
    expect(error.message).toBe("Task not found");
  });

  it("rejects a non-2xx status with a GameTaskError", async () => {
    const { client } = setup(new Response(null, { status: 403 }));
    const error = await rejection(client.getTask("t1"));
    expect(error.code).toBeUndefined();
    expect(error.message).toMatch(/403/);
  });

  it("rejects a network error with a GameTaskError", async () => {
    const { client } = setup(new TypeError("Failed to fetch"));
    const error = await rejection(client.cancelTask("t1"));
    expect(error.message).toMatch(/Failed to fetch/);
  });

  it("rejects a body that is not JSON with a GameTaskError", async () => {
    const { client } = setup(new Response("<html>", { status: 200 }));
    await rejection(client.getTask("t1"));
  });

  it("rejects a malformed result with a GameTaskError", async () => {
    const { client } = setup(
      json({ jsonrpc: "2.0", id: 1, result: { task: { id: "t1" } } }),
      json({ jsonrpc: "2.0", id: 2, result: { nope: true } }),
      json({ jsonrpc: "2.0", id: 3 }),
    );
    await rejection(client.startLevel(1));
    await rejection(client.getTask("t1"));
    await rejection(client.getTask("t1"));
  });

  it("rejects a failed card fetch with a GameTaskError", async () => {
    const { client } = setup(new Response(null, { status: 404 }));
    await rejection(client.discover());
  });
});
