import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseShowFrame } from "../../game/protocol";
import { createGameClient, type GameSocket } from "./game-client";

const URL = "ws://127.0.0.1:3003/events";

const context = JSON.stringify({ type: "context", key: "state", text: "L1" });
const board = {
  type: "board",
  rev: 3,
  cols: 2,
  rows: 2,
  mines: 1,
  cells: "1.F*",
  status: "lost",
  pending: "B1",
};

class FakeSocket implements GameSocket {
  static instances: FakeSocket[] = [];
  onopen: GameSocket["onopen"] = null;
  onclose: GameSocket["onclose"] = null;
  onerror: GameSocket["onerror"] = null;
  onmessage: GameSocket["onmessage"] = null;
  close = vi.fn();
  sent: string[] = [];

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  open() {
    this.onopen?.(new Event("open"));
  }

  drop() {
    this.onclose?.(new Event("close") as CloseEvent);
  }

  send(data: string) {
    this.sent.push(data);
  }

  receive(data: unknown) {
    this.onmessage?.({ data } as MessageEvent);
  }
}

function setup() {
  const onStatus = vi.fn();
  const onMessage = vi.fn();
  const onView = vi.fn();
  const onRejected = vi.fn();
  const client = createGameClient({
    url: URL,
    WebSocketImpl: FakeSocket,
    onStatus,
    onMessage,
    onView,
    onRejected,
  });
  return { client, onStatus, onMessage, onView, onRejected };
}

function socket(index: number): FakeSocket {
  const found = FakeSocket.instances[index];
  if (!found) throw new Error(`no socket ${index}`);
  return found;
}

describe("createGameClient", () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("goes connecting, then connected on open", () => {
    const { client, onStatus } = setup();
    client.connect();
    expect(socket(0).url).toBe(URL);
    expect(onStatus.mock.calls).toEqual([["connecting"]]);
    socket(0).open();
    expect(onStatus.mock.calls).toEqual([["connecting"], ["connected"]]);
  });

  it("passes a valid frame to onMessage parsed", () => {
    const { client, onMessage, onView, onRejected } = setup();
    client.connect();
    socket(0).open();
    socket(0).receive(context);
    expect(onMessage).toHaveBeenCalledWith({
      type: "context",
      key: "state",
      text: "L1",
    });
    expect(onRejected).not.toHaveBeenCalled();
    expect(onView).not.toHaveBeenCalled();
  });

  it("passes an invalid frame to onRejected with the reason, not to onMessage", () => {
    const { client, onMessage, onView, onRejected } = setup();
    client.connect();
    socket(0).open();
    socket(0).receive("{not json");
    socket(0).receive(new ArrayBuffer(4));
    expect(onRejected.mock.calls).toEqual([
      ["frame is not valid JSON"],
      ["frame is not text"],
    ]);
    expect(onMessage).not.toHaveBeenCalled();
    expect(onView).not.toHaveBeenCalled();
  });

  it("passes a board frame to onView only", () => {
    const { client, onMessage, onView, onRejected } = setup();
    client.connect();
    socket(0).open();
    socket(0).receive(JSON.stringify(board));
    expect(onView.mock.calls).toEqual([[board]]);
    expect(onMessage).not.toHaveBeenCalled();
    expect(onRejected).not.toHaveBeenCalled();

    socket(0).receive(context);
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onView).toHaveBeenCalledTimes(1);
  });

  it("passes a malformed board frame to onRejected, not to onView", () => {
    const { client, onMessage, onView, onRejected } = setup();
    client.connect();
    socket(0).open();
    socket(0).receive(JSON.stringify({ ...board, cells: "1.F" }));
    expect(onRejected.mock.calls).toEqual([
      ["cells must be 4 characters of . F * 0-8"],
    ]);
    expect(onView).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("goes disconnected on close and reconnects after 3 s", () => {
    const { client, onStatus } = setup();
    client.connect();
    socket(0).open();
    socket(0).drop();
    expect(onStatus).toHaveBeenLastCalledWith("disconnected");

    vi.advanceTimersByTime(2_999);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(onStatus).toHaveBeenLastCalledWith("disconnected");
    socket(1).open();
    expect(onStatus).toHaveBeenLastCalledWith("connected");
  });

  it("stays disconnected through failed retries until a socket opens", () => {
    const { client, onStatus } = setup();
    client.connect();
    socket(0).drop();
    vi.advanceTimersByTime(3_000);
    socket(1).drop();
    vi.advanceTimersByTime(3_000);
    expect(FakeSocket.instances).toHaveLength(3);
    expect(onStatus.mock.calls).toEqual([["connecting"], ["disconnected"]]);

    socket(2).open();
    expect(onStatus.mock.calls).toEqual([
      ["connecting"],
      ["disconnected"],
      ["connected"],
    ]);
  });

  it("goes connecting again on connect() after disconnect()", () => {
    const { client, onStatus } = setup();
    client.connect();
    socket(0).drop();
    client.disconnect();
    client.connect();
    expect(onStatus.mock.calls).toEqual([
      ["connecting"],
      ["disconnected"],
      ["off"],
      ["connecting"],
    ]);
  });

  it("disconnect() goes off and closes the socket", () => {
    const { client, onStatus } = setup();
    client.connect();
    socket(0).open();
    client.disconnect();
    expect(onStatus).toHaveBeenLastCalledWith("off");
    expect(socket(0).close).toHaveBeenCalled();
    // The close event that follows does not schedule a reconnect.
    socket(0).drop();
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(onStatus).toHaveBeenLastCalledWith("off");
  });

  it("disconnect() cancels a pending reconnect", () => {
    const { client, onStatus } = setup();
    client.connect();
    socket(0).drop();
    client.disconnect();
    expect(onStatus).toHaveBeenLastCalledWith("off");
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("connect() while already connecting opens no second socket", () => {
    const { client } = setup();
    client.connect();
    client.connect();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("ignores frames and events from a socket that was replaced by a reconnect", () => {
    const { client, onStatus, onMessage } = setup();
    client.connect();
    socket(0).open();
    socket(0).drop();
    vi.advanceTimersByTime(3_000);
    socket(1).open();
    onStatus.mockClear();

    socket(0).receive(context);
    socket(0).open();
    socket(0).drop();
    expect(onMessage).not.toHaveBeenCalled();
    expect(onStatus).not.toHaveBeenCalled();
  });

  it("ignores frames from a socket replaced by disconnect() and connect()", () => {
    const { client, onStatus, onMessage } = setup();
    client.connect();
    socket(0).open();
    client.disconnect();
    client.connect();
    socket(1).open();
    onStatus.mockClear();

    socket(0).receive(context);
    socket(0).drop();
    expect(onMessage).not.toHaveBeenCalled();
    expect(onStatus).not.toHaveBeenCalled();
    socket(1).receive(context);
    expect(onMessage).toHaveBeenCalledTimes(1);
  });

  describe("reports to the game", () => {
    function frames(index: number) {
      return socket(index).sent.map((raw) => {
        const result = parseShowFrame(raw);
        if (!result.success) throw new Error(result.reason);
        return result.frame;
      });
    }

    it("sendLine sends one valid text frame while connected", () => {
      const { client } = setup();
      client.connect();
      socket(0).open();
      client.sendLine("n1", "started");
      expect(frames(0)).toEqual([{ type: "line", id: "n1", state: "started" }]);
    });

    it("sendLine sends nothing while off, connecting or disconnected", () => {
      const { client } = setup();
      client.sendLine("n1", "over");
      client.connect();
      client.sendLine("n1", "over");
      socket(0).open();
      socket(0).drop();
      client.sendLine("n1", "over");
      client.disconnect();
      client.sendLine("n1", "over");
      expect(socket(0).sent).toEqual([]);
    });

    it("setShow sends on a change while connected", () => {
      const { client } = setup();
      client.connect();
      socket(0).open();
      client.setShow(true);
      client.setShow(true);
      client.setShow(false);
      expect(frames(0)).toEqual([
        { type: "show", running: true },
        { type: "show", running: false },
      ]);
    });

    it("declares a running show again on every open", () => {
      const { client } = setup();
      client.connect();
      client.setShow(true);
      expect(socket(0).sent).toEqual([]);
      socket(0).open();
      expect(frames(0)).toEqual([{ type: "show", running: true }]);
      socket(0).drop();
      vi.advanceTimersByTime(3_000);
      socket(1).open();
      expect(frames(1)).toEqual([{ type: "show", running: true }]);
    });

    it("setFloor sends on a change while connected", () => {
      const { client } = setup();
      client.connect();
      socket(0).open();
      client.setShow(true);
      client.setFloor(true);
      client.setFloor(true);
      client.setFloor(false);
      client.setFloor(false);
      client.setFloor(true);
      expect(frames(0)).toEqual([
        { type: "show", running: true },
        { type: "floor", busy: true },
        { type: "floor", busy: false },
        { type: "floor", busy: true },
      ]);
    });

    it("sends a busy floor again after the show frame on every open while the show runs", () => {
      const { client } = setup();
      client.connect();
      socket(0).open();
      client.setShow(true);
      client.setFloor(true);
      socket(0).drop();
      vi.advanceTimersByTime(3_000);
      socket(1).open();
      expect(frames(1)).toEqual([
        { type: "show", running: true },
        { type: "floor", busy: true },
      ]);
      client.setFloor(false);
      socket(1).drop();
      vi.advanceTimersByTime(3_000);
      socket(2).open();
      // A free floor is what the game assumes for every show it learns of.
      expect(frames(2)).toEqual([{ type: "show", running: true }]);
    });

    it("forgets a busy floor when the show stops, so the next show reports it afresh", () => {
      const { client } = setup();
      client.connect();
      socket(0).open();
      client.setShow(true);
      client.setFloor(true);
      client.setShow(false);
      client.setShow(true);
      client.setFloor(true);
      expect(frames(0)).toEqual([
        { type: "show", running: true },
        { type: "floor", busy: true },
        { type: "show", running: false },
        { type: "show", running: true },
        { type: "floor", busy: true },
      ]);
    });

    it("sends nothing on open while the show is not running", () => {
      const { client } = setup();
      client.connect();
      socket(0).open();
      client.setShow(true);
      client.setShow(false);
      socket(0).drop();
      vi.advanceTimersByTime(3_000);
      socket(1).open();
      expect(socket(1).sent).toEqual([]);
    });
  });
});
