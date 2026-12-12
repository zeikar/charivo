// The browser end of the game's data plane: one WebSocket to the game process
// that retries every 3 s until disconnect(). Each frame is validated here, so
// only parsed messages leave this module. The show's reports go the other way:
// a line's fate on the live socket, and whether the show runs and its floor is
// busy, which are declared again on every open so a reconnected game learns
// them.
import { parseGameFrame } from "../../game/protocol";
import type {
  GameViewFrame,
  GameFloorFrame,
  GameLineFrame,
  GameMessage,
  GameShowFrame,
} from "../../game/protocol";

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
  send(data: string): void;
  close(): void;
}

export interface GameClientOptions {
  url: string;
  WebSocketImpl?: new (url: string) => GameSocket;
  onStatus(status: GameClientStatus): void;
  onMessage(message: GameMessage): void;
  /** View frames come here only, never to onMessage. */
  onView(frame: GameViewFrame): void;
  onRejected(reason: string): void;
}

export interface GameClient {
  connect(): void;
  disconnect(): void;
  /** Dropped unless connected: a line over a dead socket has no one to tell. */
  sendLine(id: string, state: GameLineFrame["state"]): void;
  /** Remembered, and sent now if connected and again on every later open. */
  setShow(running: boolean): void;
  /** Like `setShow`: remembered, sent on a change and again after the show on every later open. */
  setFloor(busy: boolean): void;
}

const RECONNECT_MS = 3_000;

export function createGameClient({
  url,
  WebSocketImpl = globalThis.WebSocket,
  onStatus,
  onMessage,
  onView,
  onRejected,
}: GameClientOptions): GameClient {
  let status: GameClientStatus = "off";
  // The live socket; events from any other socket are ignored.
  let current: GameSocket | null = null;
  let showRunning = false;
  let floorBusy = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  function setStatus(next: GameClientStatus) {
    if (status === next) return;
    status = next;
    onStatus(next);
  }

  function sendFrame(frame: GameLineFrame | GameShowFrame | GameFloorFrame) {
    if (status === "connected") current?.send(JSON.stringify(frame));
  }

  function open() {
    reconnectTimer = undefined;
    const socket = new WebSocketImpl(url);
    current = socket;
    socket.onopen = () => {
      if (current !== socket) return;
      setStatus("connected");
      if (showRunning) {
        sendFrame({ type: "show", running: true });
        // The game starts every show's floor free, so only busy needs saying.
        if (floorBusy) sendFrame({ type: "floor", busy: true });
      }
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
      } else if ("view" in result) {
        onView(result.view);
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
    sendLine(id, state) {
      sendFrame({ type: "line", id, state });
    },
    setShow(running) {
      if (showRunning === running) return;
      showRunning = running;
      // The game forgets a stopped show's floor, so the next show's first
      // busy must be sent even if this one ended busy.
      if (!running) floorBusy = false;
      sendFrame({ type: "show", running });
    },
    setFloor(busy) {
      if (floorBusy === busy) return;
      floorBusy = busy;
      sendFrame({ type: "floor", busy });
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
