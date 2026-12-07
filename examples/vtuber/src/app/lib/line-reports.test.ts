import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDirector,
  createPushSource,
  DEFAULT_DIRECTOR_CONFIG,
  type AgentEvent,
  type DirectorLogEntry,
  type ShowPlan,
} from "../../director";
import { createFakePort, type FakePortOptions } from "../../director/fake-port";
import { createLineReports, type LineReports } from "./line-reports";

type Report = ["show", boolean] | ["line", string, "started" | "over"];

// No segments: only the lines a test pushes are spoken.
const EMPTY_PLAN: ShowPlan = { segments: [] };

function setup({
  plan = EMPTY_PLAN,
  port: portOptions,
  idleAfterMs = 600_000,
  minLineIntervalMs = 0,
  reports: shared,
}: {
  plan?: ShowPlan;
  port?: FakePortOptions;
  idleAfterMs?: number;
  minLineIntervalMs?: number;
  reports?: { lineReports: LineReports; calls: Report[]; floors: boolean[] };
} = {}) {
  const calls: Report[] = shared?.calls ?? [];
  // Kept apart from `calls`, so a test of the line and show reports need not
  // filter the floor out.
  const floors: boolean[] = shared?.floors ?? [];
  const lineReports =
    shared?.lineReports ??
    createLineReports({
      line: (id, state) => calls.push(["line", id, state]),
      show: (running) => calls.push(["show", running]),
      floor: (busy) => floors.push(busy),
    });
  const port = createFakePort(portOptions);
  const source = createPushSource();
  const director = createDirector({
    port,
    plan,
    config: { ...DEFAULT_DIRECTOR_CONFIG, idleAfterMs, minLineIntervalMs },
    sources: [source],
  });
  const entries: DirectorLogEntry[] = [];
  director.subscribe((snapshot, added) => {
    entries.push(...added);
    lineReports.onDirector(snapshot, added);
  });

  /** Emits a game event as the game source does: tracked, then emitted. */
  function game(id: string, overrides: Partial<AgentEvent> = {}): AgentEvent {
    const event: AgentEvent = {
      kind: "agent",
      source: "game",
      text: `News ${id}`,
      priority: "normal",
      ...overrides,
    };
    lineReports.track(id, event);
    source.push(event);
    return event;
  }

  function chat(viewer: string): void {
    source.push({ kind: "chat", viewer, text: `Hi from ${viewer}` });
  }

  return {
    calls,
    floors,
    lineReports,
    port,
    director,
    entries,
    game,
    chat,
    reports: { lineReports, calls, floors },
  };
}

function lineCalls(calls: Report[]): Report[] {
  return calls.filter((call) => call[0] === "line");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a tracked line's start and end", () => {
  it("reports started at its line-start and over at its line-end when it completes", async () => {
    const stage = setup({ port: { durationMs: 1_000 } });
    stage.director.start();

    stage.game("task-1:1");
    expect(lineCalls(stage.calls)).toEqual([["line", "task-1:1", "started"]]);

    await vi.advanceTimersByTimeAsync(999);
    expect(lineCalls(stage.calls)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(lineCalls(stage.calls)).toEqual([
      ["line", "task-1:1", "started"],
      ["line", "task-1:1", "over"],
    ]);
  });

  it("reports over when the line fails", async () => {
    const stage = setup({
      port: {
        durationMs: 500,
        respond: () => ({ status: "failed", text: "", error: "no voice" }),
      },
    });
    stage.director.start();

    stage.game("task-1:1");
    await vi.advanceTimersByTimeAsync(500);

    expect(lineCalls(stage.calls)).toEqual([
      ["line", "task-1:1", "started"],
      ["line", "task-1:1", "over"],
    ]);
  });

  it("reports over for a line cut by the game's own high event, then follows the new one", async () => {
    const stage = setup({ port: { durationMs: 5_000 } });
    stage.director.start();

    stage.game("task-1:1");
    stage.game("task-1:2", { priority: "high" });
    await vi.advanceTimersByTimeAsync(0);

    expect(
      stage.entries.find((entry) => entry.kind === "line-end"),
    ).toMatchObject({ result: { status: "cancelled" } });
    expect(lineCalls(stage.calls)).toEqual([
      ["line", "task-1:1", "started"],
      ["line", "task-1:1", "over"],
      ["line", "task-1:2", "started"],
    ]);
  });
});

describe("a tracked line that is never spoken, and untracked lines", () => {
  it("reports over at once for an event the Director ignores", () => {
    const stage = setup({ port: { durationMs: 5_000 } });
    stage.director.start();

    stage.game("task-1:1");
    // Inside the agent cooldown.
    stage.game("task-1:2");

    expect(lineCalls(stage.calls)).toEqual([
      ["line", "task-1:1", "started"],
      ["line", "task-1:2", "over"],
    ]);
  });

  it("reports over for a line dropped stale in the queue", async () => {
    const stage = setup({ port: { durationMs: 5_000 } });
    stage.director.start();

    stage.chat("ann");
    stage.game("task-1:1", { expiresAt: Date.now() + 1_000 });
    expect(lineCalls(stage.calls)).toEqual([]);

    await vi.advanceTimersByTimeAsync(5_000);

    expect(stage.entries).toContainEqual(
      expect.objectContaining({ kind: "line-dropped", reason: "stale" }),
    );
    expect(lineCalls(stage.calls)).toEqual([["line", "task-1:1", "over"]]);
  });

  it("reports over for a line superseded by the game's newer high event", async () => {
    const stage = setup({ port: { durationMs: 5_000 } });
    stage.director.start();

    stage.chat("ann");
    stage.game("task-1:1");
    stage.game("task-1:2", { priority: "high" });

    expect(stage.entries).toContainEqual(
      expect.objectContaining({ kind: "line-dropped", reason: "superseded" }),
    );
    expect(lineCalls(stage.calls)).toEqual([["line", "task-1:1", "over"]]);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(lineCalls(stage.calls)).toEqual([
      ["line", "task-1:1", "over"],
      ["line", "task-1:2", "started"],
    ]);
  });

  it("reports nothing for chat, idle and segment lines", async () => {
    const stage = setup({
      plan: {
        segments: [
          { kind: "opening", title: "Hi", cue: "Open.", durationMs: 600_000 },
        ],
      },
      port: { durationMs: 1_000 },
      idleAfterMs: 2_000,
    });
    stage.director.start();
    stage.chat("ann");
    await vi.advanceTimersByTimeAsync(5_000);

    const spoken = stage.entries.flatMap((entry) =>
      entry.kind === "line-end" ? [entry.line.source] : [],
    );
    expect(spoken).toEqual(expect.arrayContaining(["segment", "chat", "idle"]));
    expect(stage.calls).toEqual([["show", true]]);
  });

  it("reports each id over exactly once, however its line ended", async () => {
    const stage = setup({ port: { durationMs: 3_000 } });
    stage.director.start();

    // Spoken, then cut by the high event.
    stage.game("cut");
    // Ignored: inside the agent cooldown.
    stage.game("ignored");
    stage.game("high", { priority: "high" });
    // Queued behind the high line; dropped once its deadline passes.
    stage.chat("ann");
    stage.game("stale", { expiresAt: Date.now() + 1_000, priority: "high" });
    await vi.advanceTimersByTimeAsync(20_000);

    const over = lineCalls(stage.calls).filter((call) => call[2] === "over");
    expect(over.map((call) => call[1]).sort()).toEqual(
      ["cut", "high", "ignored", "stale"].sort(),
    );
  });
});

describe("declaring the show", () => {
  it("declares show(true) once, when the Director starts running", async () => {
    const stage = setup({ port: { durationMs: 1_000 } });
    expect(stage.calls).toEqual([]);

    stage.director.start();
    expect(stage.calls).toEqual([["show", true]]);

    stage.game("task-1:1");
    stage.chat("ann");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stage.calls.filter((call) => call[0] === "show")).toEqual([
      ["show", true],
    ]);
  });

  it("declares show(false) once when the show stops, and reports no line after it", async () => {
    const stage = setup({ port: { durationMs: 5_000 } });
    stage.director.start();
    stage.game("task-1:1");

    await stage.director.stop();
    await vi.advanceTimersByTimeAsync(10_000);

    // The cut line still settled and was logged, with no one to tell.
    expect(stage.entries).toContainEqual(
      expect.objectContaining({ kind: "line-end" }),
    );
    expect(stage.calls).toEqual([
      ["show", true],
      ["line", "task-1:1", "started"],
      ["show", false],
    ]);
  });

  it("declares show(false) when the show finishes", async () => {
    const stage = setup({
      plan: { segments: [{ kind: "ending", title: "Bye", cue: "Bye." }] },
      port: { durationMs: 1_000 },
    });
    stage.director.start();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(stage.director.getSnapshot().status).toBe("finished");
    expect(stage.calls).toEqual([
      ["show", true],
      ["show", false],
    ]);
  });

  it("declares itself again on a second show and carries nothing over from the first", async () => {
    const first = setup({ port: { durationMs: 5_000 } });
    first.director.start();
    first.chat("ann");
    // Queued as line-2 when the show stops.
    first.game("old");
    await first.director.stop();

    const second = setup({
      port: { durationMs: 1_000 },
      reports: first.reports,
    });
    second.director.start();
    // Lines 1 and 2 again, in a show that never heard of "old".
    second.chat("bob");
    second.chat("cid");
    await vi.advanceTimersByTimeAsync(3_000);
    second.game("new");
    await vi.advanceTimersByTimeAsync(1_000);

    expect(second.calls).toEqual([
      ["show", true],
      ["show", false],
      ["show", true],
      ["line", "new", "started"],
      ["line", "new", "over"],
    ]);
  });
});

describe("reporting the floor", () => {
  it("reports busy as a game line goes in flight, and free as it ends", async () => {
    const stage = setup({ port: { durationMs: 1_000 } });
    stage.director.start();
    expect(stage.floors).toEqual([]);

    stage.game("task-1:1");
    expect(stage.floors).toEqual([true]);
    await vi.advanceTimersByTimeAsync(999);
    expect(stage.floors).toEqual([true]);
    await vi.advanceTimersByTimeAsync(1);
    expect(stage.floors).toEqual([true, false]);
  });

  it("reports a viewer's answer holding the floor", async () => {
    const stage = setup({ port: { durationMs: 1_000 } });
    stage.director.start();

    stage.chat("ann");
    expect(stage.floors).toEqual([true]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stage.floors).toEqual([true, false]);
  });

  it("reports idle talk holding the floor", async () => {
    const stage = setup({ port: { durationMs: 1_000 }, idleAfterMs: 2_000 });
    stage.director.start();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(stage.entries).toContainEqual(
      expect.objectContaining({
        kind: "line-start",
        line: expect.objectContaining({ source: "idle" }),
      }),
    );
    expect(stage.floors).toEqual([true]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stage.floors).toEqual([true, false]);
  });

  it("reports a segment's cue holding the floor", async () => {
    const stage = setup({
      plan: {
        segments: [
          { kind: "opening", title: "Hi", cue: "Open.", durationMs: 600_000 },
        ],
      },
      port: { durationMs: 1_000 },
    });
    stage.director.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(stage.director.getSnapshot().inFlight?.source).toBe("segment");
    expect(stage.floors).toEqual([true]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stage.floors).toEqual([true, false]);
  });

  // The show's pacing: a line pushed just after one ended waits out the
  // interval in the queue, with no line in flight.
  const INTERVAL = { port: { durationMs: 1_000 }, minLineIntervalMs: 9_000 };

  it("reports busy while a viewer's message waits out the line interval, and free once its line ends", async () => {
    const stage = setup(INTERVAL);
    stage.director.start();
    stage.game("task-1:1");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stage.floors).toEqual([true, false]);

    stage.chat("ann");
    expect(stage.director.getSnapshot()).toMatchObject({
      inFlight: null,
      queue: [expect.objectContaining({ source: "chat" })],
    });
    expect(stage.floors).toEqual([true, false, true]);

    await vi.advanceTimersByTimeAsync(8_000);
    expect(stage.director.getSnapshot().inFlight?.source).toBe("chat");
    expect(stage.floors).toEqual([true, false, true]);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(stage.director.getSnapshot()).toMatchObject({
      inFlight: null,
      queue: [],
    });
    expect(stage.floors).toEqual([true, false, true, false]);
  });

  it("reports free only once the last of two queued messages' lines ends", async () => {
    const stage = setup(INTERVAL);
    stage.director.start();
    stage.game("task-1:1");
    await vi.advanceTimersByTimeAsync(1_000);

    stage.chat("ann");
    stage.chat("bob");
    expect(stage.director.getSnapshot().queue).toHaveLength(2);
    expect(stage.floors).toEqual([true, false, true]);

    // The first answer is over, with the second still waiting.
    await vi.advanceTimersByTimeAsync(9_000);
    expect(stage.director.getSnapshot()).toMatchObject({ inFlight: null });
    expect(stage.director.getSnapshot().queue).toHaveLength(1);
    expect(stage.floors).toEqual([true, false, true]);

    await vi.advanceTimersByTimeAsync(8_999);
    expect(stage.floors).toEqual([true, false, true]);
    await vi.advanceTimersByTimeAsync(1);
    expect(stage.floors).toEqual([true, false, true, false]);
  });

  it("reports free when a queued line is dropped stale with nothing in flight", async () => {
    const stage = setup(INTERVAL);
    stage.director.start();
    stage.chat("ann");
    await vi.advanceTimersByTimeAsync(1_000);

    // Fresh at bob's start, so the Director accepts it; stale by the next one.
    stage.chat("bob");
    stage.game("task-1:1", { expiresAt: Date.now() + 9_000 });
    expect(stage.floors).toEqual([true, false, true]);

    // Bob's answer is over; the game line still waits, with nothing in flight.
    await vi.advanceTimersByTimeAsync(9_000);
    expect(stage.director.getSnapshot()).toMatchObject({ inFlight: null });
    expect(stage.director.getSnapshot().queue).toHaveLength(1);
    expect(stage.floors).toEqual([true, false, true]);

    await vi.advanceTimersByTimeAsync(8_000);
    expect(stage.entries).toContainEqual(
      expect.objectContaining({ kind: "line-dropped", reason: "stale" }),
    );
    expect(stage.director.getSnapshot()).toMatchObject({
      inFlight: null,
      queue: [],
    });
    expect(stage.floors).toEqual([true, false, true, false]);
  });

  it("reports only a change, so snapshots with a line still in flight make no call", async () => {
    const stage = setup({ port: { durationMs: 1_000 } });
    stage.director.start();

    stage.game("task-1:1");
    // Queued behind the game line: a new snapshot, the same line in flight.
    stage.chat("ann");
    stage.chat("bob");
    expect(stage.director.getSnapshot().queue).toHaveLength(2);
    expect(stage.floors).toEqual([true]);
  });

  it("reports nothing after the show leaves running, and starts over in the next show", async () => {
    const first = setup({ port: { durationMs: 5_000 } });
    first.director.start();
    first.game("task-1:1");
    expect(first.floors).toEqual([true]);

    await first.director.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(first.floors).toEqual([true]);

    const second = setup({
      port: { durationMs: 1_000 },
      reports: first.reports,
    });
    second.director.start();
    second.chat("ann");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(second.floors).toEqual([true, true, false]);
  });

  it("runs as before when made with no floor option", async () => {
    const calls: Report[] = [];
    const lineReports = createLineReports({
      line: (id, state) => calls.push(["line", id, state]),
      show: (running) => calls.push(["show", running]),
    });
    const stage = setup({
      port: { durationMs: 1_000 },
      reports: { lineReports, calls, floors: [] },
    });
    stage.director.start();
    stage.game("task-1:1");
    stage.chat("ann");
    await vi.advanceTimersByTimeAsync(2_000);
    await stage.director.stop();

    expect(calls).toEqual([
      ["show", true],
      ["line", "task-1:1", "started"],
      ["line", "task-1:1", "over"],
      ["show", false],
    ]);
  });
});
