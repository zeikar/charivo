import { afterEach, describe, expect, it, vi } from "vitest";
import { connect as tcpConnect } from "node:net";
import { WebSocket } from "ws";
import {
  A2A_AGENT_CARD_PATH,
  A2A_RPC_PATH,
  JSONRPC_PARSE_ERROR,
  parseAgentCard,
  parseTask,
} from "./a2a.ts";
import { CANCELED_STATE_TEXT } from "./match.ts";
import type { MatchSeat } from "./match.ts";
import type { OutboxTiming } from "./outbox.ts";
import type { PlayStyle } from "./play-style.ts";
import { createRulePlayer } from "./player.ts";
import type { MinesweeperPlayer } from "./player.ts";
import { GAME_EVENTS_PATH, parseGameFrame } from "./protocol.ts";
import { createGameServer } from "./server.ts";
import type { GameServer } from "./server.ts";

const ALLOWED = "http://127.0.0.1:3002";
const servers: GameServer[] = [];
const sockets: WebSocket[] = [];

const STYLE: PlayStyle = {
  digest: "Careful.",
  riskMargin: 0.1,
  hesitationMs: 2_000,
  flagMines: true,
  skill: "expert",
  opening: "corner",
};

// Every wait the game makes, cut to a millisecond so a board ends quickly.
const FAST: OutboxTiming = {
  moveCadenceMs: 1,
  cascadePauseMs: 1,
  guessHoldMinMs: 1,
  guessHoldMaxMs: 1,
  pendingMinShowMs: 1,
  spokenGapMs: 1,
  lineStartMs: 1,
  lineSpeakMs: 1,
  reflexGapMs: 1,
  stateGapMs: 1,
};

const ruleSeat = (style: PlayStyle): MatchSeat => ({
  player: createRulePlayer(style),
  usage: () => ({ llmCalls: 0, tokens: 0 }),
});

/** Plays the opening, then never decides, so the board stays mid-game. */
const stuckSeat = (): MatchSeat => {
  const player: MinesweeperPlayer = {
    decide: (_obs, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  };
  return { player, usage: () => ({ llmCalls: 0, tokens: 0 }) };
};

async function start(createSeat: (style: PlayStyle) => MatchSeat = ruleSeat) {
  const server = createGameServer({
    port: 0,
    createSeat,
    newSeed: () => 27,
    timing: FAST,
  });
  servers.push(server);
  const address = await server.listen();
  return { address, base: `http://127.0.0.1:${address.port}` };
}

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  for (const server of servers.splice(0)) await server.close();
  vi.restoreAllMocks();
});

function connect(port: number, origin?: string) {
  const ws = new WebSocket(
    `ws://127.0.0.1:${port}${GAME_EVENTS_PATH}`,
    origin ? { origin } : undefined,
  );
  sockets.push(ws);
  const frames: string[] = [];
  ws.on("message", (data) => frames.push(data.toString()));
  const opened = new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return { ws, frames, opened };
}

function rpc(
  base: string,
  method: string,
  params: unknown,
  headers: Record<string, string> = {},
) {
  return fetch(`${base}${A2A_RPC_PATH}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "A2A-Version": "1.0",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

function startBoard(base: string) {
  return rpc(base, "SendMessage", {
    message: {
      messageId: "m1",
      role: "ROLE_USER",
      parts: [{ text: "start board beginner" }, { data: STYLE }],
    },
  });
}

// SendMessage wraps the task as `{ task }`; GetTask returns it bare.
async function taskOf(response: Response) {
  const body = (await response.json()) as { result: Record<string, unknown> };
  const parsed = parseTask(body.result.task ?? body.result);
  if (!parsed.success) throw new Error(parsed.reason);
  return parsed.task;
}

function frameKind(raw: string): string {
  const parsed = parseGameFrame(raw);
  if (!parsed.success) throw new Error(`invalid frame: ${raw}`);
  return "board" in parsed ? "board" : parsed.message.type;
}

async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("game server", () => {
  it("binds to loopback only", async () => {
    const { address } = await start();
    expect(address.address).toBe("127.0.0.1");
  });

  it("serves an Agent Card that parses", async () => {
    const { base } = await start();
    const response = await fetch(`${base}${A2A_AGENT_CARD_PATH}`);
    expect(response.status).toBe(200);
    expect(parseAgentCard(await response.json()).success).toBe(true);
  });

  it("runs a board to completion over repeated GetTask", async () => {
    const { base } = await start();
    const started = await taskOf(await startBoard(base));
    expect(started.status.state).toBe("TASK_STATE_WORKING");
    let state = started.status.state;
    await until(async () => {
      state = (await taskOf(await rpc(base, "GetTask", { id: started.id })))
        .status.state;
      return state === "TASK_STATE_COMPLETED";
    });
    expect(state).toBe("TASK_STATE_COMPLETED");
  });

  it("sends board, state and notify frames to a socket connected before the board", async () => {
    const { address, base } = await start();
    const client = connect(address.port);
    await client.opened;
    const started = await taskOf(await startBoard(base));
    await until(async () => {
      const task = await taskOf(await rpc(base, "GetTask", { id: started.id }));
      return task.status.state === "TASK_STATE_COMPLETED";
    });
    await until(() =>
      client.frames.some((raw) => raw.includes('"status":"won"')),
    );
    expect(new Set(client.frames.map(frameKind))).toEqual(
      new Set(["board", "context", "notify"]),
    );
    // The opening's board, then its state, then its line.
    expect(client.frames.slice(0, 3).map(frameKind)).toEqual([
      "board",
      "context",
      "notify",
    ]);
  });

  it("sends nothing to a socket connected before any board", async () => {
    const { address } = await start();
    const client = connect(address.port);
    await client.opened;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(client.frames).toEqual([]);
  });

  it("sends the current board at once to a socket connected mid-board", async () => {
    const { address, base } = await start(stuckSeat);
    const started = await taskOf(await startBoard(base));
    expect(started.status.state).toBe("TASK_STATE_WORKING");
    const client = connect(address.port);
    await client.opened;
    await until(() => client.frames.length > 0);
    const first = parseGameFrame(client.frames[0] ?? "");
    expect(first).toMatchObject({
      success: true,
      board: { type: "board", status: "playing" },
    });
  });

  it("sends the canceled frames when a board is canceled", async () => {
    const { address, base } = await start(stuckSeat);
    const client = connect(address.port);
    await client.opened;
    const started = await taskOf(await startBoard(base));
    await until(() => client.frames.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const before = client.frames.length;
    const canceled = await taskOf(
      await rpc(base, "CancelTask", { id: started.id }),
    );
    expect(canceled.status.state).toBe("TASK_STATE_CANCELED");
    // The two connections are read independently, so wait for the frames.
    await until(() => client.frames.length >= before + 2);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const after = client.frames.slice(before).map((raw) => parseGameFrame(raw));
    expect(after).toEqual([
      {
        success: true,
        board: expect.objectContaining({ status: "canceled" }),
      },
      {
        success: true,
        message: { type: "context", key: "state", text: CANCELED_STATE_TEXT },
      },
    ]);
  });

  it("lets no text from a throwing player reach a frame, a task or the console", async () => {
    const fakeKey = "sk-test-FAKEKEY0123456789abcdefghij";
    const logged: unknown[] = [];
    for (const method of ["log", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => {
        logged.push(...args);
      });
    }
    const { address, base } = await start((style) => ({
      player: {
        decide: () => Promise.reject(new Error(`401 for key ${fakeKey}`)),
      },
      usage: ruleSeat(style).usage,
    }));
    const client = connect(address.port);
    await client.opened;
    const started = await taskOf(await startBoard(base));
    let task = started;
    await until(async () => {
      task = await taskOf(await rpc(base, "GetTask", { id: started.id }));
      return task.status.state === "TASK_STATE_COMPLETED";
    });
    await until(() =>
      client.frames.some((raw) => raw.includes('"status":"won"')),
    );
    expect(logged.length).toBeGreaterThan(0);
    expect(client.frames.join("\n")).not.toContain(fakeKey);
    expect(JSON.stringify(task)).not.toContain(fakeKey);
    expect(logged.map(String).join("\n")).not.toContain(fakeKey);
  });

  describe("refusals", () => {
    it("rejects a disallowed origin on POST /a2a", async () => {
      const { base } = await start();
      const refused = await rpc(
        base,
        "GetTask",
        { id: "x" },
        { Origin: "http://example.com" },
      );
      expect(refused.status).toBe(403);
    });

    it("refuses a WebSocket upgrade from a disallowed origin", async () => {
      const { address } = await start();
      const client = connect(address.port, "http://example.com");
      await expect(client.opened).rejects.toThrow(/403/);
    });

    it("accepts a WebSocket upgrade from an allowed origin", async () => {
      const { address } = await start();
      const client = connect(address.port, ALLOWED);
      await expect(client.opened).resolves.toBeUndefined();
    });

    it("rejects a non-JSON content type with 415", async () => {
      const { base } = await start();
      const response = await fetch(`${base}${A2A_RPC_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "{}",
      });
      expect(response.status).toBe(415);
    });

    it("rejects a body over 16 KB with 413", async () => {
      const { base } = await start();
      const response = await fetch(`${base}${A2A_RPC_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "A2A-Version": "1.0" },
        body: JSON.stringify({ pad: "x".repeat(17 * 1024) }),
      });
      expect(response.status).toBe(413);
    });

    it("answers invalid JSON with a -32700 response", async () => {
      const { base } = await start();
      const response = await fetch(`${base}${A2A_RPC_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "A2A-Version": "1.0" },
        body: "{not json",
      });
      const body = (await response.json()) as { error: { code: number } };
      expect(body.error.code).toBe(JSONRPC_PARSE_ERROR);
    });

    it("answers an allowed-origin preflight with CORS headers", async () => {
      const { base } = await start();
      const response = await fetch(`${base}${A2A_RPC_PATH}`, {
        method: "OPTIONS",
        headers: {
          Origin: ALLOWED,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type,a2a-version",
        },
      });
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe(ALLOWED);
      expect(response.headers.get("vary")).toContain("Origin");
      const allowed = response.headers.get("access-control-allow-headers");
      expect(allowed).toContain("content-type");
      expect(allowed).toContain("a2a-version");
    });

    it("allows the localhost origin", async () => {
      const { address, base } = await start();
      const response = await rpc(
        base,
        "GetTask",
        { id: "x" },
        { Origin: "http://localhost:3002" },
      );
      expect(response.status).toBe(200);
      const client = connect(address.port, "http://localhost:3002");
      await expect(client.opened).resolves.toBeUndefined();
    });

    it("refuses a preflight from a disallowed origin", async () => {
      const { base } = await start();
      const response = await fetch(`${base}${A2A_RPC_PATH}`, {
        method: "OPTIONS",
        headers: { Origin: "http://example.com" },
      });
      expect(response.status).toBe(403);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    });

    it("answers 405 to a non-POST method on /a2a", async () => {
      const { base } = await start();
      const response = await fetch(`${base}${A2A_RPC_PATH}`, {
        method: "PUT",
        body: "{}",
      });
      expect(response.status).toBe(405);
    });

    it("answers a wrong-path upgrade with 404", async () => {
      const { address } = await start();
      const ws = new WebSocket(`ws://127.0.0.1:${address.port}/nope`);
      sockets.push(ws);
      await expect(
        new Promise((_, reject) => ws.once("error", reject)),
      ).rejects.toThrow(/404/);
    });

    it("survives a malformed upgrade request", async () => {
      const { address, base } = await start();
      const raw = tcpConnect(address.port, "127.0.0.1");
      const reply = await new Promise<string>((resolve, reject) => {
        let data = "";
        raw.on("data", (chunk) => (data += chunk.toString()));
        raw.on("close", () => resolve(data));
        raw.on("error", reject);
        raw.write(
          "GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
            "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
        );
      });
      expect(reply).toContain("400");
      expect((await fetch(`${base}${A2A_AGENT_CARD_PATH}`)).status).toBe(200);
    });

    it("returns 404 for an unknown path", async () => {
      const { base } = await start();
      expect((await fetch(`${base}/nope`)).status).toBe(404);
    });
  });
});
