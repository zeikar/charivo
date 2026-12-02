import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createOutbox,
  DEFAULT_OUTBOX_TIMING,
  type OutboxTiming,
} from "./outbox.ts";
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
): SalienceCandidate {
  return { score, draft: { urgency, ttlMs: 20_000, text } };
}

const reflexDraft: NotifyDraft = {
  urgency: "normal",
  ttlMs: 3_000,
  text: "You must guess.",
  affectHint: "surprised",
  speak: false,
};

function setup(timing?: Partial<OutboxTiming>) {
  const raws: string[] = [];
  let ids = 0;
  const outbox = createOutbox({
    send: (raw) => raws.push(raw),
    now: () => Date.now(),
    newId: () => `n${++ids}`,
    timing,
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
      highGapMs: 16_000,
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

  it("holds a high until 16 s after the last high, regardless of a normal between", async () => {
    const { outbox, spokenTexts } = setup();
    outbox.offer([candidate(100, "high", "boom 1")]);
    await vi.advanceTimersByTimeAsync(12_000);
    // 12 s after the high: the spoken gap is open, the high gap is not.
    outbox.offer([candidate(60)]);
    outbox.offer([candidate(100, "high", "boom 2")]);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(spokenTexts()).toEqual(["boom 1", "line 60"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(spokenTexts()).toEqual(["boom 1", "line 60", "boom 2"]);
  });

  it("sends a high at once after a recent normal", async () => {
    const { outbox, spokenTexts } = setup();
    outbox.offer([candidate(60)]);
    await vi.advanceTimersByTimeAsync(1_000);
    outbox.offer([candidate(100, "high", "boom")]);
    expect(spokenTexts()).toEqual(["line 60", "boom"]);
  });

  it("holds a normal offered 5 s after a high until 11 s", async () => {
    const { outbox, spokenTexts } = setup();
    outbox.offer([candidate(100, "high", "boom")]);
    await vi.advanceTimersByTimeAsync(5_000);
    outbox.offer([candidate(60)]);
    await vi.advanceTimersByTimeAsync(5_999);
    expect(spokenTexts()).toEqual(["boom"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(spokenTexts()).toEqual(["boom", "line 60"]);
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

  it("drops a held candidate when a better one is sent at once", async () => {
    const { outbox, spokenTexts } = setup();
    outbox.offer([candidate(60)]);
    await vi.advanceTimersByTimeAsync(1_000);
    outbox.offer([candidate(70)]);
    outbox.offer([candidate(100, "high", "boom")]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(spokenTexts()).toEqual(["line 60", "boom"]);
  });

  it("ignores an empty offer", async () => {
    const { outbox, raws } = setup();
    outbox.offer([]);
    await vi.advanceTimersByTimeAsync(60_000);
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
    expect(outbox.lastBoard()).toBeNull();
    outbox.board(BOARD);
    outbox.board({ ...BOARD, rev: 2, pending: "B2" });
    expect(raws).toHaveLength(2);
    expect(outbox.lastBoard()).toBe(raws[1]);
    expect(JSON.parse(outbox.lastBoard()!)).toEqual({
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
    outbox.board({ ...BOARD, cells: "1..." + "." });
    expect(raws).toEqual([]);
    expect(outbox.lastBoard()).toBeNull();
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
    outbox.offer([candidate(100, "high", "boom")]);
    outbox.offer([candidate(90)]);
    outbox.state("b");
    outbox.reset();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(kinds()).toEqual(["notify:line 60", "state:a", "notify:boom"]);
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
