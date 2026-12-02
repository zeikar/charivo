// The browser end of the game's data plane: one WebSocket to the game process
// that retries every 3 s until disconnect(). Each frame is validated here, so
// only parsed messages leave this module.
import { parseGameFrame } from "../../game/protocol";
import type { GameBoardFrame, GameMessage } from "../../game/protocol";

/**
 * `connecting` is the first attempt after connect(); once a socket closes the
 * status stays `disconnected` through every retry until one opens.
 */
export type GameClientStatus =
  | "off"
  | "connecting"
  | "connected"
  | "disconnected";

/** The part of the browser WebSocket the client uses. */
export interface GameSocket {
  onopen: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  close(): void;
}

export interface GameClientOptions {
  url: string;
  WebSocketImpl?: new (url: string) => GameSocket;
  onStatus(status: GameClientStatus): void;
  onMessage(message: GameMessage): void;
  /** Board frames come here only, never to onMessage. */
  onBoard(frame: GameBoardFrame): void;
  onRejected(reason: string): void;
}

export interface GameClient {
  connect(): void;
  disconnect(): void;
}

const RECONNECT_MS = 3_000;

export function createGameClient({
  url,
  WebSocketImpl = globalThis.WebSocket,
  onStatus,
  onMessage,
  onBoard,
  onRejected,
}: GameClientOptions): GameClient {
  let status: GameClientStatus = "off";
  // The live socket; events from any other socket are ignored.
  let current: GameSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  function setStatus(next: GameClientStatus) {
    if (status === next) return;
    status = next;
    onStatus(next);
  }

  function open() {
    reconnectTimer = undefined;
    const socket = new WebSocketImpl(url);
    current = socket;
    socket.onopen = () => {
      if (current === socket) setStatus("connected");
    };
    socket.onmessage = (event) => {
      if (current !== socket) return;
      if (typeof event.data !== "string") {
        onRejected("frame is not text");
        return;
      }
      const result = parseGameFrame(event.data);
      if (!result.success) {
        onRejected(result.reason);
      } else if ("board" in result) {
        onBoard(result.board);
      } else {
        onMessage(result.message);
      }
    };
    // An error is always followed by a close, which does the retry.
    socket.onerror = () => {};
    socket.onclose = () => {
      if (current !== socket) return;
      current = null;
      setStatus("disconnected");
      reconnectTimer = setTimeout(open, RECONNECT_MS);
    };
  }

  return {
    connect() {
      if (status !== "off") return;
      setStatus("connecting");
      open();
    },
    disconnect() {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      const socket = current;
      current = null;
      socket?.close();
      setStatus("off");
    },
  };
}
