import {
  CharivoError,
  createCharivo,
  type BrainTurnResult,
  type Charivo,
  type ConversationBrain,
  type LLMClient,
  type LLMMessage,
  type Renderer,
  type TTSManager,
} from "@charivo/core";
import { createCascadeBrain, createLLMManager } from "@charivo/llm";
import { createRenderManager } from "@charivo/render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDirector,
  DEFAULT_DIRECTOR_CONFIG,
  type AgentEvent,
  type DirectorLogEntry,
  type ExternalShowEvent,
  type ShowPlan,
} from "../director";
import { agentEventInput } from "../director/line-input";
import { HARU_AFFECT_MAP, HARU_CHARACTER } from "../app/lib/character";
import { createReplyReview } from "../app/lib/reply-review";
import type { GameNotifyMessage } from "../game/protocol";
import { createCharivoCascadePort } from "./charivo-cascade-port";
import {
  createCharivoGameSource,
  GAME_OFFLINE_NOTE,
  type GameFeed,
  type GameFeedEvent,
  type GameSourceReport,
} from "./charivo-game-source";

const HARU_EXPRESSIONS = [
  "smile",
  "laugh",
  "angry",
  "sad",
  "surprised",
  "shy",
  "nervous",
  "relieved",
];

const SHORT_PLAN: ShowPlan = {
  segments: [
    {
      kind: "opening",
      title: "Hello",
      cue: "Greet the viewers.",
      durationMs: 600_000,
    },
    { kind: "ending", title: "Bye", cue: "Say goodbye." },
  ],
};

// One timeline for the renderer, the model and the Director, so a test can
// assert what happened first.
type Order = string[];

function createScriptedClient(order: Order) {
  const requests: LLMMessage[][] = [];
  const client: LLMClient = {
    async call(messages) {
      requests.push(messages.map((message) => ({ ...message })));
      order.push("request");
      return `Reply ${requests.length}.`;
    },
  };
  return { client, requests };
}

// speak() settles when its timer runs out or when stop() lands.
function createFakeTTS(durationMs: number): TTSManager {
  const playing = new Set<() => void>();
  return {
    speak(): Promise<void> {
      return new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          playing.delete(finish);
          resolve();
        };
        const timer = setTimeout(finish, durationMs);
        playing.add(finish);
      });
    },
    async stop() {
      for (const finish of [...playing]) finish();
    },
    setVoice() {},
    isSupported: () => true,
  };
}

// What the face actually did: the real render manager calls these.
function createSpyRenderer(order: Order) {
  const calls: string[] = [];
  const record = (call: string) => {
    calls.push(call);
    order.push(call);
  };
  const renderer: Renderer = {
    initialize: async () => {},
    destroy: async () => {},
    render: async () => {},
    playExpression: (expressionId) => record(`play:${expressionId}`),
    stopExpression: () => record("stop"),
    getAvailableExpressions: () => [...HARU_EXPRESSIONS],
  };
  return { renderer, calls };
}

function createHandFeed() {
  const listeners = new Set<(event: GameFeedEvent) => void>();
  const feed: GameFeed = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    feed,
    deliver(event: GameFeedEvent) {
      for (const listener of [...listeners]) listener(event);
    },
    get listenerCount() {
      return listeners.size;
    },
  };
}

// A brain whose silent writes settle when the test says, to drive the
// adapter through late, failed and out-of-order settlements.
function createDeferredBrain() {
  const writes: { text: string; settle(result: BrainTurnResult): void }[] = [];
  const control = { refuseNext: false };
  const brain: Pick<ConversationBrain, "submit"> = {
    submit(input) {
      if (control.refuseNext) {
        control.refuseNext = false;
        throw new CharivoError("The brain refused the input.");
      }
      let settle!: (result: BrainTurnResult) => void;
      const done = new Promise<BrainTurnResult>((resolve) => {
        settle = resolve;
      });
      writes.push({ text: input.text, settle });
      return {
        id: `input-${writes.length}`,
        done,
        cancel: () => Promise.resolve(),
      };
    },
  };
  return { brain, writes, control };
}

const LANDED: BrainTurnResult = { status: "silent" };
const REFUSED: BrainTurnResult = {
  status: "failed",
  stage: "generate",
  text: "",
  error: new CharivoError("The history refused the entry."),
};

function setup({ durationMs = 1_000 }: { durationMs?: number } = {}) {
  const order: Order = [];
  const llm = createScriptedClient(order);
  const spy = createSpyRenderer(order);
  const brain: ConversationBrain = createCascadeBrain(
    createLLMManager(llm.client, { directionRole: "user" }),
    { review: createReplyReview(async () => ({})) },
  );
  const charivo: Charivo = createCharivo({
    brain,
    tts: createFakeTTS(durationMs),
    renderer: createRenderManager(spy.renderer),
    character: HARU_CHARACTER,
  });
  charivo.setAffectMap(HARU_AFFECT_MAP);
  const cancelledIds: string[] = [];
  charivo.on("turn:cancelled", ({ turnId }) => cancelledIds.push(turnId));
  const hand = createHandFeed();
  const reports: GameSourceReport[] = [];
  const source = createCharivoGameSource({
    feed: hand.feed,
    brain,
    body: charivo,
    report: (entry) => reports.push(entry),
  });
  const port = createCharivoCascadePort(brain);
  return {
    order,
    llm,
    spy,
    brain,
    charivo,
    cancelledIds,
    hand,
    reports,
    source,
    port,
  };
}

type Stage = ReturnType<typeof setup>;

/** Starts the source alone, recording what it emits. */
function startAlone(stage: Stage): ExternalShowEvent[] {
  const emitted: ExternalShowEvent[] = [];
  stage.source.start((event) => emitted.push(event));
  return emitted;
}

/** Runs a Director over the source, logging its agent decisions to the order. */
function startDirector(stage: Stage) {
  const port = createCharivoCascadePort(stage.brain);
  const speak = vi.spyOn(port, "speak");
  const director = createDirector({
    port,
    plan: SHORT_PLAN,
    // No idle filler: only the opening and the game's lines are spoken.
    config: { ...DEFAULT_DIRECTOR_CONFIG, idleAfterMs: 600_000 },
    sources: [stage.source],
  });
  const entries: DirectorLogEntry[] = [];
  director.subscribe((_snapshot, added) => {
    for (const entry of added) {
      entries.push(entry);
      if (entry.kind === "decision" && entry.event.kind === "agent") {
        stage.order.push(`decision:${entry.decision.kind}`);
      }
    }
  });
  director.start();
  return { director, entries, speak };
}

function notify(overrides: Partial<GameNotifyMessage> = {}): GameFeedEvent {
  return {
    kind: "message",
    message: {
      type: "notify",
      id: "task-1:2",
      sentAt: Date.now(),
      urgency: "normal",
      ttlMs: 10_000,
      text: "A boss appeared on level one",
      affectHint: "surprised",
      ...overrides,
    },
  };
}

function context(text: string): GameFeedEvent {
  return { kind: "message", message: { type: "context", key: "state", text } };
}

const OFFLINE: GameFeedEvent = { kind: "offline" };

function eventEntries(brain: ConversationBrain) {
  return brain.getHistory().filter((message) => message.type === "event");
}

function requestText(request: LLMMessage[] | undefined): string {
  return JSON.stringify(request ?? []);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the arbitration gate: a game reflex on the real render manager", () => {
  it("shows the mapped face before the Director decides and before the line's request, then releases it", async () => {
    const stage = setup({ durationMs: 5_000 });
    startDirector(stage);
    // The opening line is speaking: the reflex lands during a performance.
    await vi.advanceTimersByTimeAsync(100);
    expect(stage.charivo.getFloor().state).toBe("speaking");
    const requestsBefore = stage.llm.requests.length;
    stage.order.length = 0;

    stage.hand.deliver(notify({ affectHint: "surprised" }));

    expect(stage.order).toEqual(["play:surprised", "decision:enqueue"]);
    // The reflex costs no request.
    expect(stage.llm.requests).toHaveLength(requestsBefore);

    await vi.advanceTimersByTimeAsync(1_499);
    expect(stage.spy.calls).toEqual(["play:surprised"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(stage.spy.calls).toEqual(["play:surprised", "stop"]);

    // The opening ends and the game's line is requested after all of that.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stage.order).toEqual([
      "play:surprised",
      "decision:enqueue",
      "stop",
      "request",
    ]);
    expect(requestText(stage.llm.requests.at(-1))).toContain(
      "A boss appeared on level one",
    );
  });

  it("keeps the reflex up past the end of the line it arrived during", async () => {
    const stage = setup({ durationMs: 1_000 });
    const { entries } = startDirector(stage);
    await vi.advanceTimersByTimeAsync(500);
    expect(stage.charivo.getFloor().state).toBe("speaking");

    const reflexAt = Date.now();
    stage.hand.deliver(notify({ affectHint: "angry" }));
    expect(stage.spy.calls).toEqual(["play:angry"]);

    await vi.advanceTimersByTimeAsync(1_499);
    expect(stage.spy.calls).toEqual(["play:angry"]);
    // Inside the hold, the opening ended and the game's line started.
    const openingEnd = entries.find(
      (entry) => entry.kind === "line-end" && entry.line.source === "segment",
    );
    const gameStart = entries.find(
      (entry) => entry.kind === "line-start" && entry.line.source === "agent",
    );
    expect(openingEnd?.at).toBeGreaterThan(reflexAt);
    expect(gameStart?.at).toBeGreaterThan(reflexAt);
    expect(gameStart?.at).toBeLessThan(reflexAt + 1_500);
    await vi.advanceTimersByTimeAsync(1);
    expect(stage.spy.calls).toEqual(["play:angry", "stop"]);
  });
});

describe("the notification deadline", () => {
  it("drops a notify past sentAt + ttlMs with no reflex and no line, and reports it", async () => {
    const stage = setup();
    const emitted = startAlone(stage);
    const now = Date.now();

    stage.hand.deliver(notify({ id: "late", sentAt: now - 10_001 }));
    stage.hand.deliver(notify({ id: "edge", sentAt: now - 10_000 }));
    await vi.advanceTimersByTimeAsync(2_000);

    expect(stage.spy.calls).toEqual([]);
    expect(emitted).toEqual([]);
    expect(stage.reports).toEqual([
      { kind: "expired", id: "late", lateByMs: 1 },
      { kind: "expired", id: "edge", lateByMs: 0 },
    ]);
  });

  it("holds the reflex for the 800 ms left and carries sentAt + ttlMs as expiresAt", async () => {
    const stage = setup();
    const emitted = startAlone(stage);
    const sentAt = Date.now() - 9_200;

    stage.hand.deliver(notify({ sentAt, ttlMs: 10_000 }));

    expect(stage.spy.calls).toEqual(["play:surprised"]);
    expect(emitted).toEqual([
      {
        kind: "agent",
        source: "game",
        text: "A boss appeared on level one",
        priority: "normal",
        expiresAt: sentAt + 10_000,
      },
    ]);
    expect(stage.reports).toEqual([
      {
        kind: "reflex",
        id: "task-1:2",
        affect: "surprised",
        expressionId: "surprised",
        holdMs: 800,
      },
    ]);
    await vi.advanceTimersByTimeAsync(799);
    expect(stage.spy.calls).toEqual(["play:surprised"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(stage.spy.calls).toEqual(["play:surprised", "stop"]);
  });

  it("holds the reflex for 1,500 ms when more time is left, with the same expiresAt rule", async () => {
    const stage = setup();
    const emitted = startAlone(stage);
    const sentAt = Date.now() - 1_000;

    stage.hand.deliver(notify({ sentAt, ttlMs: 10_000, urgency: "high" }));

    expect((emitted[0] as AgentEvent).expiresAt).toBe(sentAt + 10_000);
    expect((emitted[0] as AgentEvent).priority).toBe("high");
    await vi.advanceTimersByTimeAsync(1_499);
    expect(stage.spy.calls).toEqual(["play:surprised"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(stage.spy.calls).toEqual(["play:surprised", "stop"]);
  });

  it("never sets expiresAt later than now + ttlMs for a sentAt in the future", () => {
    const stage = setup();
    const emitted = startAlone(stage);
    const now = Date.now();

    stage.hand.deliver(notify({ sentAt: now + 5_000, ttlMs: 10_000 }));

    expect((emitted[0] as AgentEvent).expiresAt).toBe(now + 10_000);
    expect(stage.reports).toEqual([
      expect.objectContaining({ kind: "reflex", holdMs: 1_500 }),
    ]);
  });
});

describe("the line a notify becomes", () => {
  it("is an event from source game", async () => {
    const stage = setup({ durationMs: 1_000 });
    const { speak } = startDirector(stage);
    await vi.advanceTimersByTimeAsync(100);

    stage.hand.deliver(notify());
    await vi.advanceTimersByTimeAsync(2_000);

    expect(speak).toHaveBeenLastCalledWith(
      agentEventInput("game", "A boss appeared on level one"),
    );
  });

  it("shows only the face for a reaction-only notify, even with nothing queued", async () => {
    const stage = setup({ durationMs: 1_000 });
    const emitted = startAlone(stage);

    stage.hand.deliver(notify({ affectHint: "angry", speak: false }));

    expect(stage.spy.calls).toEqual(["play:angry"]);
    expect(emitted).toEqual([]);
    expect(stage.reports).toMatchObject([{ kind: "reflex", affect: "angry" }]);
  });

  it("still shows the reflex when the Director ignores the event", async () => {
    const stage = setup({ durationMs: 5_000 });
    const { entries } = startDirector(stage);
    await vi.advanceTimersByTimeAsync(100);

    stage.hand.deliver(notify({ id: "a", affectHint: "surprised" }));
    stage.hand.deliver(notify({ id: "b", affectHint: "sad" }));

    const decisions = entries.flatMap((entry) =>
      entry.kind === "decision" && entry.event.kind === "agent"
        ? [entry.decision]
        : [],
    );
    expect(decisions.map((decision) => decision.kind)).toEqual([
      "enqueue",
      "ignore",
    ]);
    expect(decisions[1]).toEqual({ kind: "ignore", reason: "source-cooldown" });
    expect(stage.spy.calls).toEqual(["play:surprised", "play:sad"]);
  });

  it("plays nothing for an unmapped hint or no hint, and still queues the line", async () => {
    const stage = setup();
    const emitted = startAlone(stage);

    stage.hand.deliver(notify({ id: "a", affectHint: "sleepy" }));
    stage.hand.deliver(notify({ id: "b", affectHint: undefined }));
    await vi.advanceTimersByTimeAsync(2_000);

    expect(stage.spy.calls).toEqual([]);
    expect(emitted).toHaveLength(2);
    expect(stage.reports).toEqual([
      {
        kind: "reflex",
        id: "a",
        affect: "sleepy",
        expressionId: null,
        holdMs: 1_500,
      },
    ]);
  });

  it("picks the face by urgency: a high happy is the big laugh, a lower one the smile", () => {
    const stage = setup();
    startAlone(stage);

    stage.hand.deliver(
      notify({ id: "a", affectHint: "happy", urgency: "high" }),
    );
    stage.hand.deliver(
      notify({ id: "b", affectHint: "happy", urgency: "normal" }),
    );
    stage.hand.deliver(
      notify({ id: "c", affectHint: "happy", urgency: "low" }),
    );

    expect(
      stage.reports.map((entry) =>
        entry.kind === "reflex" ? entry.expressionId : entry.kind,
      ),
    ).toEqual(["laugh", "smile", "smile"]);
    expect(stage.spy.calls).toEqual(["play:laugh", "play:smile"]);
  });

  it("subscribes once when start() is called twice", () => {
    const stage = setup();
    const first: ExternalShowEvent[] = [];
    const second: ExternalShowEvent[] = [];
    stage.source.start((event) => first.push(event));
    stage.source.start((event) => second.push(event));
    expect(stage.hand.listenerCount).toBe(1);

    stage.hand.deliver(notify({ affectHint: undefined }));
    expect(first).toHaveLength(1);
    expect(second).toEqual([]);

    stage.source.stop();
    expect(stage.hand.listenerCount).toBe(0);
  });

  it("ignores a feed that still delivers after stop()", async () => {
    const stage = setup();
    const submit = vi.spyOn(stage.brain, "submit");
    let listener: ((event: GameFeedEvent) => void) | null = null;
    // Its unsubscribe does nothing, as a feed fanning out from a snapshot
    // may still call a listener removed during that delivery.
    const leaky: GameFeed = {
      subscribe(next) {
        listener = next;
        return () => {};
      },
    };
    const reports: GameSourceReport[] = [];
    const source = createCharivoGameSource({
      feed: leaky,
      brain: stage.brain,
      body: stage.charivo,
      report: (entry) => reports.push(entry),
    });
    const emitted: ExternalShowEvent[] = [];
    source.start((event) => emitted.push(event));
    source.stop();

    listener!(notify());
    listener!(context("Level 1 beat 1 of 8"));
    await vi.advanceTimersByTimeAsync(2_000);

    expect(emitted).toEqual([]);
    expect(stage.spy.calls).toEqual([]);
    expect(submit).not.toHaveBeenCalled();
    expect(reports).toEqual([]);
  });

  it("tells onHint the hint of each event it emits, by the event's text", () => {
    const stage = setup();
    const hints: unknown[] = [];
    const source = createCharivoGameSource({
      feed: stage.hand.feed,
      brain: stage.brain,
      body: stage.charivo,
      report: () => {},
      onHint: (text, hint) => hints.push([text, hint]),
    });
    source.start(() => {});

    stage.hand.deliver(notify({ urgency: "high", affectHint: "sad" }));
    stage.hand.deliver(notify({ affectHint: undefined }));
    stage.hand.deliver(notify({ speak: false }));

    expect(hints).toEqual([
      ["A boss appeared on level one", { affect: "sad", intensity: 0.9 }],
    ]);
  });

  it("tells onEvent the notify's id and the very event it emits, before the emit", () => {
    const stage = setup();
    const order: unknown[] = [];
    const source = createCharivoGameSource({
      feed: stage.hand.feed,
      brain: stage.brain,
      body: stage.charivo,
      report: () => {},
      onEvent: (id, event) => order.push(["onEvent", id, event]),
    });
    source.start((event) => order.push(["emit", event]));

    stage.hand.deliver(notify({ id: "task-1:7" }));

    expect(order).toHaveLength(2);
    const [[seen, id, tracked], [emitted, event]] = order as [
      [string, string, AgentEvent],
      [string, AgentEvent],
    ];
    expect([seen, id, emitted]).toEqual(["onEvent", "task-1:7", "emit"]);
    expect(tracked).toBe(event);
  });

  it("does not call onEvent for a reaction-only notify, an expired one or a context", () => {
    const stage = setup();
    const onEvent = vi.fn();
    const source = createCharivoGameSource({
      feed: stage.hand.feed,
      brain: stage.brain,
      body: stage.charivo,
      report: () => {},
      onEvent,
    });
    source.start(() => {});

    stage.hand.deliver(notify({ id: "face", speak: false }));
    stage.hand.deliver(notify({ id: "late", sentAt: Date.now() - 10_000 }));
    stage.hand.deliver(context("Level 1 beat 1 of 8"));

    expect(onEvent).not.toHaveBeenCalled();
  });

  it("does nothing before start() or after stop()", async () => {
    const stage = setup();
    const submit = vi.spyOn(stage.brain, "submit");
    expect(stage.hand.listenerCount).toBe(0);

    const emitted = startAlone(stage);
    expect(stage.hand.listenerCount).toBe(1);
    stage.source.stop();
    expect(stage.hand.listenerCount).toBe(0);

    stage.hand.deliver(notify());
    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    stage.hand.deliver(OFFLINE);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(emitted).toEqual([]);
    expect(stage.spy.calls).toEqual([]);
    expect(submit).not.toHaveBeenCalled();
    expect(stage.reports).toEqual([]);
  });
});

describe("silent game context", () => {
  it("keeps one event entry with the latest state, with no request and no line", async () => {
    const stage = setup();
    const emitted = startAlone(stage);

    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    stage.hand.deliver(context("Level 1 beat 2 of 8"));
    await vi.advanceTimersByTimeAsync(2_000);

    expect(eventEntries(stage.brain)).toEqual([
      expect.objectContaining({
        source: "game",
        content: "Level 1 beat 2 of 8",
      }),
    ]);
    expect(stage.llm.requests).toHaveLength(0);
    expect(stage.charivo.getFloor().state).toBe("idle");
    expect(emitted).toEqual([]);
  });

  it("does not cancel a line in flight, and the next request carries only the latest state", async () => {
    const stage = setup({ durationMs: 1_000 });
    startAlone(stage);
    const speaking = stage.port.speak(agentEventInput("game", "First news"));
    await vi.advanceTimersByTimeAsync(100);

    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    stage.hand.deliver(context("Level 1 beat 2 of 8"));
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(speaking).resolves.toEqual({
      status: "completed",
      text: "Reply 1.",
    });
    expect(stage.cancelledIds).toEqual([]);

    const next = stage.port.speak(agentEventInput("game", "Second news"));
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(next).resolves.toMatchObject({ status: "completed" });
    const request = requestText(stage.llm.requests.at(-1));
    expect(request).toContain("Level 1 beat 2 of 8");
    expect(request).not.toContain("Level 1 beat 1 of 8");
  });

  it("reports a submit() that throws", () => {
    const stage = setup();
    const reports: GameSourceReport[] = [];
    const source = createCharivoGameSource({
      feed: stage.hand.feed,
      brain: {
        submit: () => {
          throw new Error("no body attached");
        },
      },
      body: stage.charivo,
      report: (entry) => reports.push(entry),
    });
    source.start(() => {});

    stage.hand.deliver(context("Level 1 beat 1 of 8"));

    expect(reports).toEqual([
      { kind: "error", message: expect.stringContaining("no body attached") },
    ]);
  });
});

describe("the game feed going offline", () => {
  it("replaces the state with one offline note, with no request, and reports it", async () => {
    const stage = setup();
    startAlone(stage);

    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    stage.hand.deliver(OFFLINE);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(eventEntries(stage.brain)).toEqual([
      expect.objectContaining({ source: "game", content: GAME_OFFLINE_NOTE }),
    ]);
    expect(stage.llm.requests).toHaveLength(0);
    expect(stage.reports).toEqual([{ kind: "offline-note" }]);
  });

  it("prompts the next line with the note and not the old state", async () => {
    const stage = setup();
    startAlone(stage);
    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    stage.hand.deliver(OFFLINE);

    const speaking = stage.port.speak(agentEventInput("chat", "Hello"));
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(speaking).resolves.toMatchObject({ status: "completed" });

    const request = requestText(stage.llm.requests.at(-1));
    expect(request).toContain(GAME_OFFLINE_NOTE);
    expect(request).not.toContain("Level 1 beat 1 of 8");
  });

  it("changes nothing when this show wrote no state, and submits once for two offlines in a row", async () => {
    const stage = setup();
    const submit = vi.spyOn(stage.brain, "submit");
    startAlone(stage);

    stage.hand.deliver(OFFLINE);
    await vi.advanceTimersByTimeAsync(0);
    expect(submit).not.toHaveBeenCalled();
    expect(stage.reports).toEqual([]);

    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    stage.hand.deliver(OFFLINE);
    stage.hand.deliver(OFFLINE);
    await vi.advanceTimersByTimeAsync(0);
    stage.hand.deliver(OFFLINE);
    await vi.advanceTimersByTimeAsync(0);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(stage.reports).toEqual([{ kind: "offline-note" }]);
  });

  it("replaces the note with a context that arrives afterwards", async () => {
    const stage = setup();
    startAlone(stage);

    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    stage.hand.deliver(OFFLINE);
    stage.hand.deliver(context("Level 2 beat 1 of 8"));
    await vi.advanceTimersByTimeAsync(0);

    expect(eventEntries(stage.brain)).toEqual([
      expect.objectContaining({
        source: "game",
        content: "Level 2 beat 1 of 8",
      }),
    ]);
  });

  it("forgets the written state at the next start", () => {
    const stage = setup();
    const submit = vi.spyOn(stage.brain, "submit");
    startAlone(stage);
    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    stage.source.stop();

    startAlone(stage);
    stage.hand.deliver(OFFLINE);

    expect(submit).toHaveBeenCalledTimes(1);
    expect(stage.reports).toEqual([]);
  });
});

describe("writes that settle later", () => {
  function deferredStage() {
    const stage = setup();
    const deferred = createDeferredBrain();
    const reports: GameSourceReport[] = [];
    const source = createCharivoGameSource({
      feed: stage.hand.feed,
      brain: deferred.brain,
      body: stage.charivo,
      report: (entry) => reports.push(entry),
    });
    source.start(() => {});
    return {
      stage,
      writes: deferred.writes,
      control: deferred.control,
      reports,
      source,
    };
  }

  it("reports a context that settles failed", async () => {
    const { stage, writes, reports } = deferredStage();
    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    writes[0]!.settle(REFUSED);
    await vi.advanceTimersByTimeAsync(0);

    expect(reports).toEqual([
      { kind: "error", message: "The history refused the entry." },
    ]);
  });

  it("retries the offline note at the next offline when the note settled failed", async () => {
    const { stage, writes, reports } = deferredStage();
    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    writes[0]!.settle(LANDED);
    stage.hand.deliver(OFFLINE);
    writes[1]!.settle(REFUSED);
    await vi.advanceTimersByTimeAsync(0);

    expect(reports).toEqual([
      { kind: "error", message: "The history refused the entry." },
    ]);
    stage.hand.deliver(OFFLINE);
    expect(writes.map((entry) => entry.text)).toEqual([
      "Level 1 beat 1 of 8",
      GAME_OFFLINE_NOTE,
      GAME_OFFLINE_NOTE,
    ]);
    writes[2]!.settle(LANDED);
    await vi.advanceTimersByTimeAsync(0);
    expect(reports.at(-1)).toEqual({ kind: "offline-note" });
  });

  it("writes the note over a context still pending", () => {
    const { stage, writes } = deferredStage();
    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    stage.hand.deliver(OFFLINE);

    expect(writes.map((entry) => entry.text)).toEqual([
      "Level 1 beat 1 of 8",
      GAME_OFFLINE_NOTE,
    ]);
  });

  it("retries the note when it settles failed after a context submit() threw", async () => {
    const { stage, writes, control, reports } = deferredStage();
    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    writes[0]!.settle(LANDED);
    stage.hand.deliver(OFFLINE);
    control.refuseNext = true;
    stage.hand.deliver(context("Level 1 beat 2 of 8"));
    writes[1]!.settle(REFUSED);
    await vi.advanceTimersByTimeAsync(0);

    expect(reports).toEqual([
      { kind: "error", message: "The brain refused the input." },
      { kind: "error", message: "The history refused the entry." },
    ]);
    stage.hand.deliver(OFFLINE);
    expect(writes.map((entry) => entry.text)).toEqual([
      "Level 1 beat 1 of 8",
      GAME_OFFLINE_NOTE,
      GAME_OFFLINE_NOTE,
    ]);
  });

  it("reports nothing for a write that settles after stop()", async () => {
    const { stage, writes, reports, source } = deferredStage();
    stage.hand.deliver(context("Level 1 beat 1 of 8"));
    source.stop();
    writes[0]!.settle(REFUSED);
    await vi.advanceTimersByTimeAsync(0);

    expect(reports).toEqual([]);
  });
});
