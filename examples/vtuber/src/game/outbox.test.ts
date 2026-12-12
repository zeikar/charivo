import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createOutbox,
  DEFAULT_OUTBOX_TIMING,
  type Outbox,
  type OutboxTiming,
} from "./outbox.ts";
import { GATED_TTL_MS, WAITED_TTL_MS, waited } from "./lines.ts";
import { parseGameFrame } from "./protocol.ts";
import type { GameBoardFrame, GameMessage } from "./protocol.ts";
import type { NotifyDraft, SalienceCandidate } from "./salience.ts";

const BOARD: GameBoardFrame = {
  type: "board",
  rev: 1,
  cols: 2,
  rows: 2,
  mines: 1,
  cells: "1...",
  status: "playing",
};

function candidate(
  score: number,
  urgency: NotifyDraft["urgency"] = "normal",
  text = `line ${score}`,
  gate?: SalienceCandidate["gate"],
): SalienceCandidate {
  const out: SalienceCandidate = {
    score,
    draft: { urgency, ttlMs: 20_000, text },
  };
  // A gated line expires before the game stops waiting for it to start.
  if (gate !== undefined) {
    out.gate = gate;
    out.draft.ttlMs = GATED_TTL_MS;
  }
  return out;
}

const gated = (
  score: number,
  text = `gated ${score}`,
  gate: SalienceCandidate["gate"] = "move",
) => candidate(score, "high", text, gate);

const reflexDraft: NotifyDraft = {
  urgency: "normal",
  ttlMs: 3_000,
  text: "You must guess.",
  affectHint: "surprised",
  speak: false,
};

function setup(
  timing?: Partial<OutboxTiming>,
  options: {
    listener?: () => unknown;
    onSend?: (raw: string, outbox: Outbox) => void;
  } = {},
) {
  const raws: string[] = [];
  let ids = 0;
  const outbox: Outbox = createOutbox({
    send: (raw) => {
      raws.push(raw);
      options.onSend?.(raw, outbox);
    },
    now: () => Date.now(),
    newId: () => `n${++ids}`,
    timing,
    listener: options.listener,
  });
  // What reached the wire, as the show parses it.
  const messages = () =>
    raws.flatMap((raw) => {
      const result = parseGameFrame(raw);
      return result.success && "message" in result ? [result.message] : [];
    });
  const spokenTexts = () =>
    messages().flatMap((m) =>
      m.type === "notify" && m.speak !== false ? [m.text] : [],
    );
  const kinds = () =>
    messages().map((m: GameMessage) =>
      m.type === "context" ? `state:${m.text}` : `notify:${m.text}`,
    );
  return { outbox, raws, messages, spokenTexts, kinds };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("timing", () => {
  it("defaults to the planned values and takes overrides", () => {
    expect(DEFAULT_OUTBOX_TIMING).toEqual({
      moveCadenceMs: 1_200,
      cascadePauseMs: 2_000,
      guessHoldMinMs: 2_000,
      guessHoldMaxMs: 3_000,
      pendingMinShowMs: 1_000,
      spokenGapMs: 11_000,
      lineStartMs: 12_000,
      lineSpeakMs: 17_000,
      reflexGapMs: 4_000,
      stateGapMs: 3_000,
    });
    const { outbox } = setup({ spokenGapMs: 5 });
    expect(outbox.timing).toEqual({ ...DEFAULT_OUTBOX_TIMING, spokenGapMs: 5 });
  });
});

describe("spoken notifies", () => {
  it("sends the best candidate at once, stamped with an id and sentAt", () => {
    const { outbox, messages } = setup();
    const start = Date.now();
    outbox.offer([candidate(10), candidate(60), candidate(30)]);
    expect(messages()).toEqual([
      {
        type: "notify",
        id: "n1",
        sentAt: start,
        urgency: "normal",
        ttlMs: 20_000,
        text: "line 60",
      },
    ]);
  });

  it("holds a normal until 11 s after the last spoken notify", async () => {
    const { outbox, spokenTexts } = setup();
    outbox.offer([candidate(60)]);
    await vi.advanceTimersByTimeAsync(5_000);
    outbox.offer([candidate(61)]);
    await vi.advanceTimersByTimeAsync(5_999);
    expect(spokenTexts()).toEqual(["line 60"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(spokenTexts()).toEqual(["line 60", "line 61"]);
  });

  it("holds only the highest-scoring candidate", async () => {
    const { outbox, spokenTexts } = setup();
    outbox.offer([candidate(60)]);
    await vi.advanceTimersByTimeAsync(1_000);
    outbox.offer([candidate(30)]);
    outbox.offer([candidate(70)]);
    outbox.offer([candidate(40)]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(spokenTexts()).toEqual(["line 60", "line 70"]);
  });

  it("ignores an empty offer", async () => {
    const { outbox, raws } = setup();
    expect(outbox.offer([])).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(raws).toEqual([]);
  });
});

describe("gated notifies", () => {
  it("sends one at once inside the spoken gap and returns its id", async () => {
    const { outbox, messages } = setup();
    expect(outbox.offer([candidate(60)])).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(outbox.offer([gated(100, "boom", "end")])).toBe("n2");
    expect(messages().map((m) => m.type === "notify" && m.id)).toEqual([
      "n1",
      "n2",
    ]);
  });

  it("drops a held routine candidate", async () => {
    const { outbox, spokenTexts } = setup();
    outbox.offer([candidate(60)]);
    await vi.advanceTimersByTimeAsync(1_000);
    outbox.offer([candidate(70)]);
    outbox.offer([gated(10, "cascade")]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(spokenTexts()).toEqual(["line 60", "cascade"]);
  });

  it("counts toward the spoken gap for a routine candidate after it", async () => {
    const { outbox, spokenTexts } = setup();
    outbox.offer([gated(100, "boom", "end")]);
    await vi.advanceTimersByTimeAsync(5_000);
    outbox.offer([candidate(60)]);
    await vi.advanceTimersByTimeAsync(5_999);
    expect(spokenTexts()).toEqual(["boom"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(spokenTexts()).toEqual(["boom", "line 60"]);
  });

  it("sends the higher-scored of two gated candidates in one offer, over any routine one", async () => {
    const { outbox, spokenTexts } = setup();
    outbox.offer([
      candidate(99),
      gated(30, "cascade"),
      gated(90, "win", "end"),
    ]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(spokenTexts()).toEqual(["win"]);
  });

  it("sends gated lines back to back", () => {
    const { outbox, spokenTexts } = setup();
    outbox.offer([gated(60, "a")]);
    outbox.offer([gated(60, "b")]);
    expect(spokenTexts()).toEqual(["a", "b"]);
  });

  it("returns null for a gated frame the send guard dropped", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { outbox, raws } = setup();
    expect(outbox.offer([gated(60, "x".repeat(181))])).toBeNull();
    expect(raws).toEqual([]);
  });
});

describe("reflexes", () => {
  it("sends one, drops the next inside the reflex gap, and never holds it", async () => {
    const { outbox, messages } = setup();
    outbox.reflex(reflexDraft);
    await vi.advanceTimersByTimeAsync(3_999);
    outbox.reflex(reflexDraft);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(messages()).toHaveLength(1);
    outbox.reflex(reflexDraft);
    expect(messages()).toHaveLength(2);
    expect(messages()[1]).toMatchObject({ speak: false, id: "n2" });
  });

  it("does not count toward the spoken gap", () => {
    const { outbox, spokenTexts } = setup();
    outbox.reflex(reflexDraft);
    outbox.offer([candidate(60)]);
    expect(spokenTexts()).toEqual(["line 60"]);
  });
});

describe("state", () => {
  it("sends at most one per state gap, the latest text winning", async () => {
    const { outbox, kinds } = setup();
    outbox.state("a");
    await vi.advanceTimersByTimeAsync(1_000);
    outbox.state("b");
    outbox.state("c");
    await vi.advanceTimersByTimeAsync(1_999);
    expect(kinds()).toEqual(["state:a"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(kinds()).toEqual(["state:a", "state:c"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(kinds()).toEqual(["state:a", "state:c"]);
  });

  it("flushes the coalesced state just before a spoken notify", async () => {
    const { outbox, kinds } = setup();
    outbox.state("a");
    await vi.advanceTimersByTimeAsync(1_000);
    outbox.state("b");
    outbox.offer([candidate(60)]);
    expect(kinds()).toEqual(["state:a", "state:b", "notify:line 60"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(kinds()).toHaveLength(3);
  });

  it("flushes it before a held notify that its timer sends", async () => {
    const { outbox, kinds } = setup();
    outbox.offer([candidate(60)]);
    await vi.advanceTimersByTimeAsync(9_000);
    outbox.state("a");
    await vi.advanceTimersByTimeAsync(1_000);
    // Held until 11 s; the state gap holds "b" until 12 s.
    outbox.offer([candidate(61)]);
    outbox.state("b");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(kinds()).toEqual([
      "notify:line 60",
      "state:a",
      "state:b",
      "notify:line 61",
    ]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(kinds()).toHaveLength(4);
  });
});

describe("board frames", () => {
  it("sends every frame and keeps the last one serialized", () => {
    const { outbox, raws } = setup();
    expect(outbox.lastView()).toBeNull();
    outbox.view(BOARD);
    outbox.view({ ...BOARD, rev: 2, pending: "B2" });
    expect(raws).toHaveLength(2);
    expect(outbox.lastView()).toBe(raws[1]);
    expect(JSON.parse(outbox.lastView()!)).toEqual({
      ...BOARD,
      rev: 2,
      pending: "B2",
    });
  });
});

describe("the send guard", () => {
  it("drops an invalid frame and reports it without its text", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { outbox, raws, spokenTexts } = setup();
    const secret = "x".repeat(181);
    outbox.offer([candidate(60, "normal", secret)]);
    outbox.state(secret);
    outbox.view({ ...BOARD, cells: "1..." + "." });
    expect(raws).toEqual([]);
    expect(outbox.lastView()).toBeNull();
    expect(error).toHaveBeenCalledTimes(3);
    for (const call of error.mock.calls) {
      expect(call.join(" ")).not.toContain("xxxxxxxxxx");
    }
    // A dropped notify did not use up the gap.
    outbox.offer([candidate(61)]);
    expect(spokenTexts()).toEqual(["line 61"]);
  });
});

describe("wait", () => {
  it("resolves after the time", async () => {
    const { outbox } = setup();
    let done = false;
    void outbox.wait(1_200, new AbortController().signal).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(1_199);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it("treats a negative time as none, never handing it to a timer", async () => {
    const { outbox } = setup();
    const timers = vi.spyOn(globalThis, "setTimeout");
    let done = false;
    void outbox.wait(-486, new AbortController().signal).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    for (const [, delay] of timers.mock.calls) {
      expect(delay ?? 0).toBeGreaterThanOrEqual(0);
    }
  });

  it("rejects with the reason when aborted, during or before the wait", async () => {
    const { outbox } = setup();
    const controller = new AbortController();
    const waiting = outbox.wait(3_000, controller.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort(new Error("canceled"));
    await expect(waiting).rejects.toThrow("canceled");
    await expect(outbox.wait(1, controller.signal)).rejects.toThrow("canceled");
  });
});

describe("reset", () => {
  it("never sends the held candidate or the coalesced state afterwards", async () => {
    const { outbox, kinds } = setup();
    outbox.offer([candidate(60)]);
    outbox.state("a");
    await vi.advanceTimersByTimeAsync(1_000);
    outbox.offer([candidate(90)]);
    outbox.state("b");
    outbox.reset();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(kinds()).toEqual(["notify:line 60", "state:a"]);
  });

  it("keeps the gap from the last notify sent before it", async () => {
    const { outbox, spokenTexts } = setup();
    outbox.offer([candidate(60)]);
    await vi.advanceTimersByTimeAsync(2_000);
    outbox.offer([candidate(70)]);
    outbox.reset();
    outbox.offer([candidate(10, "low", "next board")]);
    await vi.advanceTimersByTimeAsync(8_999);
    expect(spokenTexts()).toEqual(["line 60"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(spokenTexts()).toEqual(["line 60", "next board"]);
  });
});

const SHOW = { name: "show" };
const OTHER = { name: "other" };

function listening(timing?: Partial<OutboxTiming>) {
  return setup(timing, { listener: () => SHOW });
}

/** Records a promise's fate without awaiting it. */
function track(promise: Promise<void>) {
  const fate: { done: boolean; error?: unknown } = { done: false };
  promise.then(
    () => {
      fate.done = true;
    },
    (error: unknown) => {
      fate.error = error;
    },
  );
  return fate;
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const live = () => new AbortController().signal;

describe("settled", () => {
  it("resolves at once with no listener, for null and for an unknown id", async () => {
    const alone = setup();
    const id = alone.outbox.offer([gated(60)]);
    expect(id).toBe("n1");
    const unheard = track(alone.outbox.settled(id, live()));

    const { outbox } = listening();
    outbox.offer([gated(60)]);
    const none = track(outbox.settled(null, live()));
    const unknown = track(outbox.settled("nope", live()));
    await flush();
    expect([unheard.done, none.done, unknown.done]).toEqual([true, true, true]);
  });

  it("with a listener, waits for that listener's over and ignores any other sender", async () => {
    const { outbox } = listening();
    const id = outbox.offer([gated(60)])!;
    const settled = track(outbox.settled(id, live()));
    outbox.line(id, "over", OTHER);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled.done).toBe(false);
    outbox.line(id, "over", SHOW);
    await flush();
    expect(settled.done).toBe(true);
  });

  it("rejects with the signal's reason when aborted", async () => {
    const { outbox } = listening();
    const id = outbox.offer([gated(60)]);
    const controller = new AbortController();
    const waiting = outbox.settled(id, controller.signal);
    controller.abort(new Error("canceled"));
    await expect(waiting).rejects.toThrow("canceled");
  });

  it("ends the wait on a report made from inside the send of its own frame", async () => {
    const { outbox } = setup(undefined, {
      listener: () => SHOW,
      onSend: (raw, self) => {
        const frame = JSON.parse(raw) as { type: string; id?: string };
        if (frame.type === "notify") self.line(frame.id!, "over", SHOW);
      },
    });
    const id = outbox.offer([gated(100, "boom", "end")]);
    expect(outbox.endPending()).toBe(false);
    const settled = track(outbox.settled(id, live()));
    await flush();
    expect(settled.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a gated line's timers", () => {
  it("ends the wait lineStartMs after the send", async () => {
    const { outbox } = listening();
    const settled = track(outbox.settled(outbox.offer([gated(60)]), live()));
    await vi.advanceTimersByTimeAsync(11_999);
    expect(settled.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled.done).toBe(true);
  });

  it("moves the limit to lineSpeakMs after the first started, and no further", async () => {
    const { outbox } = listening();
    const id = outbox.offer([gated(60)])!;
    const settled = track(outbox.settled(id, live()));
    await vi.advanceTimersByTimeAsync(5_000);
    outbox.line(id, "started", SHOW);
    await vi.advanceTimersByTimeAsync(10_000);
    outbox.line(id, "started", SHOW);
    // 21.999 s after the send: past lineStartMs, short of 5 s + lineSpeakMs.
    await vi.advanceTimersByTimeAsync(6_999);
    expect(settled.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled.done).toBe(true);
  });

  it("changes nothing on a started or over after the wait ended", async () => {
    const { outbox } = listening();
    const id = outbox.offer([gated(60, "boom", "end")])!;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(outbox.endPending()).toBe(false);
    outbox.line(id, "started", SHOW);
    expect(vi.getTimerCount()).toBe(0);
    const quiet = track(outbox.quiet(live()));
    outbox.line(id, "over", SHOW);
    await flush();
    expect(quiet.done).toBe(true);
    expect(outbox.endPending()).toBe(false);
  });
});

describe("a waited line", () => {
  const card = (gate?: SalienceCandidate["gate"]) =>
    waited(candidate(10, "low", "card"), gate);

  it("is sent at once inside the spoken gap with its urgency kept, and its id returned", async () => {
    const { outbox, messages } = setup();
    outbox.offer([candidate(60)]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(outbox.offer([card()])).toBe("n2");
    expect(messages()[1]).toMatchObject({
      id: "n2",
      urgency: "low",
      ttlMs: WAITED_TTL_MS,
      text: "card",
    });
  });

  it("ends its wait a margin after its TTL, with no report", async () => {
    const { outbox } = listening();
    const settled = track(outbox.settled(outbox.offer([card()]), live()));
    await vi.advanceTimersByTimeAsync(WAITED_TTL_MS + 1_999);
    expect(settled.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled.done).toBe(true);
  });

  it("after its started, waits well past lineSpeakMs and ends on its over", async () => {
    const { outbox } = listening();
    const id = outbox.offer([card()])!;
    const settled = track(outbox.settled(id, live()));
    await vi.advanceTimersByTimeAsync(5_000);
    outbox.line(id, "started", SHOW);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled.done).toBe(false);
    outbox.line(id, "over", SHOW);
    await flush();
    expect(settled.done).toBe(true);
  });

  for (const ending of ["release", "close"] as const) {
    it(`ends on ${ending}`, async () => {
      const { outbox } = listening();
      const id = outbox.offer([card()])!;
      outbox.line(id, "started", SHOW);
      const settled = track(outbox.settled(id, live()));
      if (ending === "release") outbox.release(SHOW);
      else outbox.close();
      await flush();
      expect(settled.done).toBe(true);
    });
  }
});

describe("quiet", () => {
  it("resolves at once with no listener, and when no line is being spoken", async () => {
    const alone = setup();
    alone.outbox.offer([candidate(60)]);
    alone.outbox.line("n1", "started", SHOW);
    const unheard = track(alone.outbox.quiet(live()));
    const silent = track(listening().outbox.quiet(live()));
    await flush();
    expect([unheard.done, silent.done]).toEqual([true, true]);
  });

  for (const kind of ["routine", "gated"] as const) {
    const send = (outbox: Outbox) =>
      kind === "routine"
        ? (outbox.offer([candidate(60)]), "n1")
        : outbox.offer([gated(60)])!;

    it(`is held by a ${kind} line reported started until its over`, async () => {
      const { outbox } = listening();
      const id = send(outbox);
      outbox.line(id, "started", SHOW);
      const quiet = track(outbox.quiet(live()));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(quiet.done).toBe(false);
      outbox.line(id, "over", SHOW);
      await flush();
      expect(quiet.done).toBe(true);
    });

    it(`is held by a ${kind} line until lineSpeakMs after its started`, async () => {
      const { outbox } = listening();
      const id = send(outbox);
      await vi.advanceTimersByTimeAsync(2_000);
      outbox.line(id, "started", SHOW);
      await vi.advanceTimersByTimeAsync(1_000);
      const quiet = track(outbox.quiet(live()));
      await vi.advanceTimersByTimeAsync(15_999);
      expect(quiet.done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(quiet.done).toBe(true);
    });
  }

  it("is not held by a line sent but not started, or started after the call", async () => {
    const { outbox } = listening();
    outbox.offer([candidate(60)]);
    const gatedId = outbox.offer([gated(70)])!;
    const unstarted = track(outbox.quiet(live()));
    await flush();
    expect(unstarted.done).toBe(true);

    outbox.line("n1", "started", SHOW);
    const quiet = track(outbox.quiet(live()));
    outbox.line(gatedId, "started", SHOW);
    outbox.line("n1", "over", SHOW);
    await flush();
    expect(quiet.done).toBe(true);
  });

  it("rejects with the signal's reason when aborted", async () => {
    const { outbox } = listening();
    outbox.offer([candidate(60)]);
    outbox.line("n1", "started", SHOW);
    const controller = new AbortController();
    const waiting = outbox.quiet(controller.signal);
    controller.abort(new Error("canceled"));
    await expect(waiting).rejects.toThrow("canceled");
  });
});

describe("routine lines", () => {
  it("take a started once, and only from the listener they were sent under", async () => {
    const { outbox } = listening();
    outbox.offer([candidate(60)]);
    outbox.line("n1", "started", OTHER);
    const ignored = track(outbox.quiet(live()));
    await flush();
    expect(ignored.done).toBe(true);

    outbox.line("n1", "started", SHOW);
    await vi.advanceTimersByTimeAsync(10_000);
    outbox.line("n1", "started", SHOW);
    const quiet = track(outbox.quiet(live()));
    await vi.advanceTimersByTimeAsync(6_999);
    expect(quiet.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(quiet.done).toBe(true);
  });

  it("delay neither offer nor settled for another notify while spoken", async () => {
    const { outbox, spokenTexts } = listening();
    outbox.offer([candidate(60)]);
    outbox.line("n1", "started", SHOW);
    await vi.advanceTimersByTimeAsync(11_000);
    outbox.offer([candidate(61)]);
    const id = outbox.offer([gated(70)])!;
    expect(spokenTexts()).toEqual(["line 60", "line 61", "gated 70"]);
    const settled = track(outbox.settled(id, live()));
    outbox.line(id, "over", SHOW);
    await flush();
    expect(settled.done).toBe(true);
  });

  it("are not followed when sent with no listener", async () => {
    let current: unknown = null;
    const { outbox } = setup(undefined, { listener: () => current });
    outbox.offer([candidate(60)]);
    current = SHOW;
    outbox.line("n1", "started", SHOW);
    const quiet = track(outbox.quiet(live()));
    await flush();
    expect(quiet.done).toBe(true);
  });
});

describe("the end line", () => {
  it("is followed by ended and endPending through the last end notify sent", async () => {
    const alone = setup();
    alone.outbox.offer([gated(100, "boom", "end")]);
    expect(alone.outbox.endPending()).toBe(false);

    const { outbox } = listening();
    expect(outbox.endPending()).toBe(false);
    const none = track(outbox.ended(live()));
    await flush();
    expect(none.done).toBe(true);

    const first = outbox.offer([gated(100, "boom", "end")])!;
    const second = outbox.offer([gated(90, "win", "end")])!;
    expect(outbox.endPending()).toBe(true);
    const ended = track(outbox.ended(live()));
    outbox.line(first, "over", SHOW);
    await flush();
    expect(outbox.endPending()).toBe(true);
    expect(ended.done).toBe(false);
    outbox.line(second, "over", SHOW);
    await flush();
    expect(outbox.endPending()).toBe(false);
    expect(ended.done).toBe(true);
  });

  it("outlives reset, which drops the held candidate, ends the other waits and forgets the routine lines", async () => {
    const { outbox, spokenTexts } = listening();
    outbox.offer([candidate(60)]);
    outbox.line("n1", "started", SHOW);
    const cascade = outbox.offer([gated(30, "cascade")])!;
    const end = outbox.offer([gated(100, "boom", "end")])!;
    outbox.offer([candidate(70, "normal", "held")]);
    const settled = track(outbox.settled(cascade, live()));
    const spoken = track(outbox.quiet(live()));

    outbox.reset();
    await flush();
    expect(settled.done).toBe(true);
    expect(spoken.done).toBe(true);
    outbox.line("n1", "started", SHOW);
    const quiet = track(outbox.quiet(live()));
    await flush();
    expect(quiet.done).toBe(true);

    expect(outbox.endPending()).toBe(true);
    const ended = track(outbox.ended(live()));
    outbox.line(end, "over", SHOW);
    await flush();
    expect(ended.done).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(spokenTexts()).toEqual(["line 60", "cascade", "boom"]);
  });

  it("ends on close, which leaves no timer", async () => {
    const { outbox } = listening();
    outbox.offer([candidate(60)]);
    outbox.line("n1", "started", SHOW);
    outbox.offer([gated(30, "cascade")]);
    outbox.offer([gated(100, "boom", "end")]);
    outbox.offer([candidate(70)]);
    outbox.state("a");
    outbox.state("b");
    const ended = track(outbox.ended(live()));

    outbox.close();
    await flush();
    expect(ended.done).toBe(true);
    expect(outbox.endPending()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a waited line across reset", () => {
  const card = () => waited(candidate(10, "low", "card"));

  it("is kept once started: endPending stays true and ended waits for its over", async () => {
    const { outbox } = listening();
    const id = outbox.offer([card()])!;
    outbox.line(id, "started", SHOW);
    outbox.reset();
    expect(outbox.endPending()).toBe(true);
    const ended = track(outbox.ended(live()));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ended.done).toBe(false);
    outbox.line(id, "over", SHOW);
    await flush();
    expect(ended.done).toBe(true);
    expect(outbox.endPending()).toBe(false);
  });

  for (const ending of ["release", "close"] as const) {
    it(`is kept once started until ${ending}`, async () => {
      const { outbox } = listening();
      const id = outbox.offer([card()])!;
      outbox.line(id, "started", SHOW);
      outbox.reset();
      const ended = track(outbox.ended(live()));
      await flush();
      expect(ended.done).toBe(false);
      if (ending === "release") outbox.release(SHOW);
      else outbox.close();
      await flush();
      expect(ended.done).toBe(true);
      expect(outbox.endPending()).toBe(false);
    });
  }

  it("is kept unstarted until the start bound", async () => {
    const { outbox } = listening();
    outbox.offer([card()]);
    await vi.advanceTimersByTimeAsync(2_000);
    outbox.reset();
    expect(outbox.endPending()).toBe(true);
    const ended = track(outbox.ended(live()));
    await vi.advanceTimersByTimeAsync(WAITED_TTL_MS - 1);
    expect(ended.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended.done).toBe(true);
    expect(outbox.endPending()).toBe(false);
  });

  it("leaves a line without toEnd forgotten by reset", async () => {
    const { outbox } = listening();
    const id = outbox.offer([gated(30, "cascade")])!;
    outbox.line(id, "started", SHOW);
    outbox.reset();
    expect(outbox.endPending()).toBe(false);
    const ended = track(outbox.ended(live()));
    await flush();
    expect(ended.done).toBe(true);
  });
});

describe("release", () => {
  it("ends that owner's waits and forgets its routine lines only", async () => {
    let current: unknown = SHOW;
    const { outbox } = setup(undefined, { listener: () => current });
    outbox.offer([gated(100, "boom", "end")]);
    outbox.offer([candidate(60)]);
    outbox.line("n2", "started", SHOW);
    current = OTHER;
    const cascade = outbox.offer([gated(30, "cascade")])!;
    await vi.advanceTimersByTimeAsync(11_000);
    outbox.offer([candidate(61)]);
    outbox.line("n4", "started", OTHER);
    const ended = track(outbox.ended(live()));
    const settled = track(outbox.settled(cascade, live()));

    outbox.release(SHOW);
    await flush();
    expect(ended.done).toBe(true);
    expect(outbox.endPending()).toBe(false);
    expect(settled.done).toBe(false);
    // Only the other owner's routine line holds the turn now.
    const quiet = track(outbox.quiet(live()));
    outbox.line("n4", "over", OTHER);
    await flush();
    expect(quiet.done).toBe(true);
    expect(settled.done).toBe(false);
  });
});

describe("free", () => {
  it("resolves at once with no listener, whatever any sender reported", async () => {
    const { outbox } = setup();
    outbox.floor(true, SHOW);
    const free = track(outbox.free(live()));
    await flush();
    expect(free.done).toBe(true);
  });

  it("resolves at once when the listener has not reported, or reported free", async () => {
    const { outbox } = listening();
    const unreported = track(outbox.free(live()));
    outbox.floor(true, SHOW);
    outbox.floor(false, SHOW);
    const reportedFree = track(outbox.free(live()));
    await flush();
    expect([unreported.done, reportedFree.done]).toEqual([true, true]);
  });

  it("waits after the listener reports busy until it reports free", async () => {
    const { outbox } = listening();
    outbox.floor(true, SHOW);
    const free = track(outbox.free(live()));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(free.done).toBe(false);
    outbox.floor(true, SHOW);
    await flush();
    expect(free.done).toBe(false);
    outbox.floor(false, SHOW);
    await flush();
    expect(free.done).toBe(true);
  });

  it("is neither held nor freed by another sender's report", async () => {
    const { outbox } = listening();
    outbox.floor(true, OTHER);
    const unheld = track(outbox.free(live()));
    await flush();
    expect(unheld.done).toBe(true);

    outbox.floor(true, SHOW);
    const held = track(outbox.free(live()));
    outbox.floor(false, OTHER);
    await flush();
    expect(held.done).toBe(false);
    outbox.floor(false, SHOW);
    await flush();
    expect(held.done).toBe(true);
  });

  it("ends when the listener is released", async () => {
    let current: unknown = SHOW;
    const { outbox } = setup(undefined, { listener: () => current });
    outbox.floor(true, SHOW);
    const free = track(outbox.free(live()));
    current = null;
    outbox.release(SHOW);
    await flush();
    expect(free.done).toBe(true);
  });

  it("reads a sender that becomes the listener after a release by its own last report", async () => {
    let current: unknown = SHOW;
    const { outbox } = setup(undefined, { listener: () => current });
    outbox.floor(true, SHOW);
    outbox.floor(true, OTHER);
    const free = track(outbox.free(live()));
    current = OTHER;
    outbox.release(SHOW);
    await flush();
    expect(free.done).toBe(false);
    outbox.floor(false, OTHER);
    await flush();
    expect(free.done).toBe(true);

    // The released sender's report is gone: had it been kept, its listening
    // again would hold the floor busy.
    current = SHOW;
    const again = track(outbox.free(live()));
    await flush();
    expect(again.done).toBe(true);
  });

  it("ends on close", async () => {
    const { outbox } = listening();
    outbox.floor(true, SHOW);
    const free = track(outbox.free(live()));
    outbox.close();
    await flush();
    expect(free.done).toBe(true);
  });

  it("rejects with the signal's reason when aborted, and at once on an aborted signal", async () => {
    const { outbox } = listening();
    outbox.floor(true, SHOW);
    const controller = new AbortController();
    const waiting = outbox.free(controller.signal);
    controller.abort(new Error("canceled"));
    await expect(waiting).rejects.toThrow("canceled");
    await expect(outbox.free(controller.signal)).rejects.toThrow("canceled");
  });
});
