// The game as a loopback process: the Agent Card and JSON-RPC on HTTP,
// game events on a WebSocket, both on one listener and one origin allowlist.
import { randomInt, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import type { RawData, WebSocket } from "ws";
import { A2A_AGENT_CARD_PATH, A2A_RPC_PATH, A2A_VERSION } from "./a2a.ts";
import { createGameBrain } from "./brain.ts";
import type { GameModule } from "./brain.ts";
import type { OutboxTiming } from "./outbox.ts";
import {
  GAME_ALLOWED_ORIGINS,
  GAME_EVENTS_PATH,
  GAME_HOST,
  parseShowFrame,
} from "./protocol.ts";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_BUFFERED_BYTES = 64 * 1024;

export interface GameServerOptions {
  port: number;
  games: GameModule[];
  /** Defaults to a random 32-bit seed per task. */
  newSeed?: () => number;
  timing?: Partial<OutboxTiming>;
}

export interface GameServer {
  /** Resolves with the bound address once the server is listening. */
  listen(): Promise<AddressInfo>;
  close(): Promise<void>;
}

function originAllowed(origin: string | undefined): boolean {
  return origin === undefined || GAME_ALLOWED_ORIGINS.includes(origin);
}

export function createGameServer(options: GameServerOptions): GameServer {
  const brain = createGameBrain({
    now: () => Date.now(),
    newTaskId: () => randomUUID(),
    newSeed: options.newSeed ?? (() => randomInt(2 ** 32)),
    games: options.games,
    send: (raw) => broadcast(raw),
    timing: options.timing,
    // The first show declared owns the line waits; a later one takes over
    // only the lines sent once it is first.
    listener: () => shows[0] ?? null,
  });
  const sockets = new Set<WebSocket>();
  // The sockets that declared a running show, in the order they declared.
  const shows: WebSocket[] = [];
  const wss = new WebSocketServer({
    noServer: true,
    // The show's frames are a few dozen characters, so a small cap is enough.
    maxPayload: 1024,
  });

  function stopShow(ws: WebSocket) {
    const at = shows.indexOf(ws);
    if (at === -1) return;
    shows.splice(at, 1);
    brain.release(ws);
  }

  // Anything that is not a valid show frame is dropped unlogged, so no page
  // can fill the game's log.
  function receive(ws: WebSocket, data: RawData, isBinary: boolean) {
    if (isBinary) return;
    const parsed = parseShowFrame(data.toString());
    if (!parsed.success) return;
    const { frame } = parsed;
    if (frame.type === "line") {
      brain.line(frame.id, frame.state, ws);
    } else if (frame.type === "floor") {
      // Kept only for a declared show, so stopShow releases every report kept.
      if (shows.includes(ws)) brain.floor(frame.busy, ws);
    } else if (!frame.running) {
      stopShow(ws);
    } else if (!shows.includes(ws)) {
      shows.push(ws);
    }
  }

  function corsHeaders(origin: string | undefined): Record<string, string> {
    const headers: Record<string, string> = { Vary: "Origin" };
    if (origin !== undefined) {
      headers["Access-Control-Allow-Origin"] = origin;
    }
    return headers;
  }

  function send(
    res: ServerResponse,
    status: number,
    origin: string | undefined,
    body?: unknown,
    extra: Record<string, string> = {},
  ) {
    const headers = { ...corsHeaders(origin), ...extra };
    if (body === undefined) {
      res.writeHead(status, headers);
      res.end();
      return;
    }
    res.writeHead(status, {
      ...headers,
      "Content-Type": "application/json",
    });
    res.end(JSON.stringify(body));
  }

  function readBody(req: IncomingMessage): Promise<string | null> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          req.removeAllListeners("data");
          resolve(null);
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const origin = req.headers.origin;
    if (!originAllowed(origin)) {
      send(res, 403, undefined);
      return;
    }
    const url = new URL(req.url ?? "/", `http://${GAME_HOST}`);
    if (url.pathname === A2A_AGENT_CARD_PATH && req.method === "GET") {
      const address = server.address() as AddressInfo;
      send(
        res,
        200,
        origin,
        brain.agentCard(`http://${GAME_HOST}:${address.port}`),
      );
      return;
    }
    if (url.pathname !== A2A_RPC_PATH) {
      send(res, 404, origin);
      return;
    }
    if (req.method === "OPTIONS") {
      send(res, 204, origin, undefined, {
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "content-type, a2a-version",
        "Access-Control-Max-Age": "600",
      });
      return;
    }
    if (req.method !== "POST") {
      send(res, 405, origin, undefined, { Allow: "POST, OPTIONS" });
      return;
    }
    const contentType = req.headers["content-type"] ?? "";
    if (!contentType.toLowerCase().startsWith("application/json")) {
      send(res, 415, origin);
      return;
    }
    const body = await readBody(req);
    if (body === null) {
      res.once("finish", () => req.destroy());
      send(res, 413, origin, undefined, { Connection: "close" });
      return;
    }
    const version = req.headers["a2a-version"];
    send(
      res,
      200,
      origin,
      brain.handleRpc(body, typeof version === "string" ? version : undefined),
      { "A2A-Version": A2A_VERSION },
    );
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) {
        send(res, 500, undefined);
      } else {
        res.destroy();
      }
    });
  });

  server.on("upgrade", (req, socket, head) => {
    // A reset during the raw 400/403/404 write must not become uncaught.
    socket.on("error", () => {});
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", `http://${GAME_HOST}`).pathname;
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (pathname !== GAME_EVENTS_PATH) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!originAllowed(req.headers.origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws);
      ws.on("close", () => {
        sockets.delete(ws);
        stopShow(ws);
      });
      ws.on("error", () => ws.terminate());
      // The show's declaration, its line reports and its floor.
      ws.on("message", (data, isBinary) => receive(ws, data, isBinary));
      // The view as it stands, so a page that loads mid-game draws it.
      const view = brain.lastView();
      if (view !== null) ws.send(view);
    });
  });

  function broadcast(text: string) {
    for (const ws of sockets) {
      if (ws.readyState !== ws.OPEN) continue;
      // A stalled client must not accumulate frames forever.
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        ws.terminate();
        continue;
      }
      ws.send(text);
    }
  }

  return {
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(options.port, GAME_HOST, () => {
          server.off("error", reject);
          resolve(server.address() as AddressInfo);
        });
      });
    },
    close() {
      for (const ws of sockets) ws.terminate();
      // After the sockets, so the canceled frames reach no one on shutdown.
      brain.close();
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
