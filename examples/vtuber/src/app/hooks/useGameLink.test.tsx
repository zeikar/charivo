// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GameFeedEvent } from "../../adapters/charivo-game-source";
import type { DirectorSnapshot, Line } from "../../director";
import type { A2ATask, A2ATaskState, AgentCard } from "../../game/a2a";
import type {
  GameHiLoFrame,
  GameMessage,
  GameViewFrame,
} from "../../game/protocol";
import { HARU_HIGH_LOW_STYLE, HARU_PLAY_STYLE } from "../lib/character";
import type { GameClientOptions } from "../lib/game-client";
import type { GameStartRequest } from "../lib/game-task-client";
import type { GameId } from "../lib/games";
import { useGameLink, type GameLink } from "./useGameLink";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// What the hook's own clients were handed, so a test plays the game's side.
const fake = vi.hoisted(() => ({
  socket: null as GameClientOptions | null,
  starts: [] as { request: unknown; reply: Deferred<unknown> }[],
  cancels: [] as Deferred<unknown>[],
  // The show's reports, in the order the client was asked to send them.
  reports: [] as unknown[][],
}));

vi.mock("../lib/game-client", () => ({
  createGameClient: (options: GameClientOptions) => {
    fake.socket = options;
    return {
      connect: () => {},
      disconnect: () => {},
      sendLine: (id: string, state: string) =>
        fake.reports.push(["line", id, state]),
      setShow: (running: boolean) => fake.reports.push(["show", running]),
      setFloor: (busy: boolean) => fake.reports.push(["floor", busy]),
    };
  },
}));

vi.mock("../lib/game-task-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createGameTaskClient: () => ({
    discover: () => Promise.resolve(card),
    start: (request: GameStartRequest) => {
      const reply = deferred<unknown>();
      fake.starts.push({ request, reply });
      return reply.promise;
    },
    getTask: () => new Promise(() => {}),
    cancelTask: () => {
      const reply = deferred<unknown>();
      fake.cancels.push(reply);
      return reply.promise;
    },
  }),
}));

const card: AgentCard = {
  name: "Games",
  description: "One game per task",
  version: "0.1.0",
  supportedInterfaces: [
    {
      url: "http://127.0.0.1:3003/a2a",
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
    },
  ],
  capabilities: { streaming: false },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: [],
};

function task(state: A2ATaskState): A2ATask {
  return { id: "t1", contextId: "t1", status: { state } };
}

const DECK: GameHiLoFrame = {
  type: "hilo",
  rev: 1,
  status: "playing",
  run: 1,
  left: 51,
  calls: 51,
  card: "7H",
  higher: 28,
  lower: 20,
  ifHigher: 175,
  ifLower: 245,
  rungs: [],
  banked: 0,
  trail: [],
};

const actGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

let root: Root | null = null;
let link: GameLink;

function Probe() {
  link = useGameLink();
  return null;
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

// In act: an adopt that moves the pick sets state.
function adopt(pick: GameId): GameId {
  let adopted!: GameId;
  act(() => {
    adopted = link.bridge.adopt(pick);
  });
  return adopted;
}

function mount() {
  root = createRoot(document.createElement("div"));
  act(() => root!.render(<Probe />));
}

// In act, as adopt is: a message is also appended to the activity.
function deliver(message: GameMessage) {
  act(() => fake.socket!.onMessage(message));
}

/** Everything the show's feed hears, in order. */
function feed(): GameFeedEvent[] {
  const events: GameFeedEvent[] = [];
  link.bridge.subscribe((event) => events.push(event));
  return events;
}

const state = (text: string): GameFeedEvent => ({
  kind: "message",
  message: { type: "context", key: "state", text },
});

async function mountConnected() {
  root = createRoot(document.createElement("div"));
  act(() => root!.render(<Probe />));
  act(() => fake.socket!.onStatus("connected"));
  await flush();
  expect(link.task.canStart).toBe(true);
}

beforeEach(() => {
  actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  fake.socket = null;
  fake.starts.length = 0;
  fake.cancels.length = 0;
  fake.reports.length = 0;
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  actGlobal.IS_REACT_ACT_ENVIRONMENT = false;
});

it("starts on Minesweeper and the intermediate board", () => {
  function Static() {
    const { game, settings } = useGameLink();
    return (
      <p>
        {game} {settings.minesweeper.difficulty}
      </p>
    );
  }
  expect(renderToStaticMarkup(<Static />)).toBe(
    "<p>minesweeper intermediate</p>",
  );
});

describe("the pick", () => {
  it("starts the picked game with Haru's style for it", async () => {
    await mountConnected();
    act(() => link.setSettings("minesweeper", { difficulty: "beginner" }));
    act(() => link.start());
    expect(fake.starts[0].request).toEqual({
      text: "start board beginner",
      data: HARU_PLAY_STYLE,
    });
    await act(async () =>
      fake.starts[0].reply.resolve(task("TASK_STATE_REJECTED")),
    );
    await flush();

    act(() => link.setGame("high-low"));
    expect(link.game).toBe("high-low");
    expect(link.bridge.picked()).toBe("high-low");
    act(() => link.start());
    expect(fake.starts[1].request).toEqual({
      text: "start high-low",
      data: HARU_HIGH_LOW_STYLE,
    });
  });

  it("carries the round it is given in High-Low's start, and none without one", async () => {
    await mountConnected();
    act(() => link.setGame("high-low"));
    act(() => link.start(2));
    expect(fake.starts[0].request).toEqual({
      text: "start high-low round 2",
      data: HARU_HIGH_LOW_STYLE,
    });
    await act(async () =>
      fake.starts[0].reply.resolve(task("TASK_STATE_REJECTED")),
    );
    await flush();

    act(() => link.start());
    expect(fake.starts[1].request).toEqual({
      text: "start high-low",
      data: HARU_HIGH_LOW_STYLE,
    });
  });

  it("keeps the difficulty while High-Low is picked", async () => {
    await mountConnected();
    act(() => link.setSettings("minesweeper", { difficulty: "beginner" }));
    act(() => link.setGame("high-low"));
    act(() => link.setGame("minesweeper"));
    expect(link.settings.minesweeper.difficulty).toBe("beginner");
  });

  it("refuses a change while a Start is pending or its task is live", async () => {
    await mountConnected();
    // Both calls in one act: the second runs before any render shows pending.
    act(() => {
      link.start();
      link.setGame("high-low");
    });
    expect(link.game).toBe("minesweeper");
    expect(link.bridge.picked()).toBe("minesweeper");

    await act(async () =>
      fake.starts[0].reply.resolve(task("TASK_STATE_WORKING")),
    );
    await flush();
    act(() => link.setGame("high-low"));
    expect(link.bridge.picked()).toBe("minesweeper");

    act(() => link.cancelTask());
    await act(async () => fake.cancels[0].resolve(task("TASK_STATE_CANCELED")));
    await flush();
    act(() => link.setGame("high-low"));
    expect(link.game).toBe("high-low");
    expect(link.bridge.picked()).toBe("high-low");
  });
});

describe("adopt", () => {
  it("gives the pick when no frame is in play", async () => {
    await mountConnected();
    expect(adopt("high-low")).toBe("high-low");
    act(() => fake.socket!.onView({ ...DECK, status: "over" }));
    expect(adopt("minesweeper")).toBe("minesweeper");
  });

  it("takes the game of a frame in play and makes it the pick", async () => {
    await mountConnected();
    act(() => fake.socket!.onView(DECK));
    expect(adopt("minesweeper")).toBe("high-low");
    expect(link.bridge.picked()).toBe("high-low");
    expect(link.game).toBe("high-low");

    act(() => link.start());
    expect(fake.starts[0].request).toMatchObject({ text: "start high-low" });
  });

  it("forgets the frame once the game drops", async () => {
    await mountConnected();
    act(() => fake.socket!.onView(DECK));
    act(() => fake.socket!.onStatus("disconnected"));
    expect(link.view).toBeNull();
    expect(adopt("minesweeper")).toBe("minesweeper");
  });

  it("changes nothing while the page's own Start is pending", async () => {
    await mountConnected();
    act(() => link.start());
    expect(link.task.pending).toBe(true);
    act(() => fake.socket!.onView(DECK));
    expect(adopt("minesweeper")).toBe("minesweeper");
    expect(link.bridge.picked()).toBe("minesweeper");
    expect(link.game).toBe("minesweeper");
  });

  it("changes nothing while the page's own task is live", async () => {
    await mountConnected();
    act(() => link.start());
    await act(async () =>
      fake.starts[0].reply.resolve(task("TASK_STATE_WORKING")),
    );
    await flush();
    // The page's task is a board, so whatever frame is in play is not
    // allowed to move the pick; a deck frame stands in for a wrong one.
    act(() => fake.socket!.onView(DECK));
    expect(adopt("minesweeper")).toBe("minesweeper");
    expect(link.bridge.picked()).toBe("minesweeper");
    expect(link.game).toBe("minesweeper");
  });
});

describe("the line reports", () => {
  function snapshot(inFlight: Line | null): DirectorSnapshot {
    return {
      status: "running",
      segmentIndex: null,
      inFlight,
      queue: [],
      counters: {
        linesSpoken: 0,
        linesCancelled: 0,
        linesFailed: 0,
        eventsIgnored: 0,
        cueLeaks: 0,
      },
      error: null,
    };
  }

  it("send the show and its floor through the live client", async () => {
    await mountConnected();
    const line = { id: "line-1", source: "chat" } as Line;

    link.bridge.lines.onDirector(snapshot(null), []);
    link.bridge.lines.onDirector(snapshot(line), []);
    link.bridge.lines.onDirector(snapshot(null), []);

    expect(fake.reports).toEqual([
      ["show", true],
      ["floor", true],
      ["floor", false],
    ]);
  });
});

describe("the app's own state", () => {
  const OVER: GameHiLoFrame = { ...DECK, rev: 9, status: "over" };
  const NOTIFY: GameMessage = {
    type: "notify",
    id: "n1",
    sentAt: Date.now(),
    urgency: "normal",
    ttlMs: 10_000,
    text: "The deck is over.",
  };

  it("reaches every feed subscriber as a state, connected or not, and sends nothing to the game", async () => {
    mount();
    const first = feed();
    const second = feed();
    link.noteState("Play is done.");
    expect(first).toEqual([state("Play is done.")]);
    expect(second).toEqual([state("Play is done.")]);

    act(() => fake.socket!.onStatus("connected"));
    await flush();
    link.noteState("Still done.");
    expect(first).toEqual([state("Play is done."), state("Still done.")]);
    expect(fake.reports).toEqual([]);
    expect(fake.starts).toEqual([]);
  });

  it("follows a game state with the follower's text in the same call, handing it the latest frame", async () => {
    await mountConnected();
    const events = feed();
    const seen: (GameViewFrame | null)[] = [];
    link.followState((view) => {
      seen.push(view);
      return "Play is done.";
    });
    act(() => fake.socket!.onView(OVER));
    let during: GameFeedEvent[] = [];
    act(() => {
      fake.socket!.onMessage({ type: "context", key: "state", text: "Over." });
      during = [...events];
    });
    expect(during).toEqual([state("Over."), state("Play is done.")]);
    expect(seen).toEqual([OVER]);

    deliver(NOTIFY);
    expect(events).toEqual([
      state("Over."),
      state("Play is done."),
      { kind: "message", message: NOTIFY },
    ]);
  });

  it("adds nothing for a follower's null, asks it on no notify, and drops it on followState(null)", async () => {
    await mountConnected();
    const events = feed();
    const follower = vi.fn<(view: GameViewFrame | null) => string | null>(
      () => null,
    );
    link.followState(follower);
    deliver({ type: "context", key: "state", text: "Card 7." });
    expect(events).toEqual([state("Card 7.")]);
    deliver(NOTIFY);
    expect(follower).toHaveBeenCalledTimes(1);

    follower.mockReturnValue("Play is done.");
    link.followState(null);
    deliver({ type: "context", key: "state", text: "Over." });
    expect(follower).toHaveBeenCalledTimes(1);
    expect(events).toEqual([
      state("Card 7."),
      { kind: "message", message: NOTIFY },
      state("Over."),
    ]);
  });

  it("writes the same note again only when forced, as the history window may have dropped it", async () => {
    await mountConnected();
    const events = feed();
    link.noteState("Play is done.");
    link.noteState("Play is done.");
    link.noteState("Play is done.", { force: true });
    expect(events).toEqual([state("Play is done."), state("Play is done.")]);
  });

  it("writes a note the feed's last state already has only once a game state has come between", async () => {
    await mountConnected();
    const events = feed();
    link.followState(() => "Play is done.");
    deliver({ type: "context", key: "state", text: "Over." });
    link.noteState("Play is done.");
    expect(events).toEqual([state("Over."), state("Play is done.")]);

    link.followState(null);
    deliver({ type: "context", key: "state", text: "No deck is running." });
    link.noteState("Play is done.");
    link.noteState("Play is done.");
    expect(events.slice(2)).toEqual([
      state("No deck is running."),
      state("Play is done."),
    ]);

    // The game source puts its offline note in the slot.
    act(() => fake.socket!.onStatus("disconnected"));
    link.noteState("Play is done.");
    expect(events.slice(4)).toEqual([
      { kind: "offline" },
      state("Play is done."),
    ]);
  });
});
