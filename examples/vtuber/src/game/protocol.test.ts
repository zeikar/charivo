import { describe, expect, it } from "vitest";
import {
  GAME_ALLOWED_ORIGINS,
  GAME_CONTEXT_KEY,
  GAME_EVENTS_PATH,
  GAME_HOST,
  GAME_MAX_FRAME_CHARS,
  GAME_MAX_TEXT_LENGTH,
  GAME_PORT,
  HILO_BASE_POINTS,
  HILO_MAX_POINTS,
  parseGameFrame,
  parseShowFrame,
  SHOW_MAX_FRAME_CHARS,
} from "./protocol";

const notify = {
  type: "notify",
  id: "task-1:3",
  sentAt: 1_700_000_000_000,
  urgency: "high",
  ttlMs: 8_000,
  text: "A boss appeared!",
  affectHint: "surprised",
};

const context = { type: "context", key: "state", text: "Level 1, 3 lives." };

function parse(frame: unknown) {
  return parseGameFrame(
    typeof frame === "string" ? frame : JSON.stringify(frame),
  );
}

function rejected(frame: unknown): string {
  const result = parse(frame);
  if (result.success) throw new Error("expected a rejection");
  return result.reason;
}

describe("game protocol constants", () => {
  it("pins the loopback address and the one context key", () => {
    expect(GAME_HOST).toBe("127.0.0.1");
    expect(GAME_PORT).toBe(3003);
    expect(GAME_EVENTS_PATH).toBe("/events");
    expect(GAME_CONTEXT_KEY).toBe("state");
    expect(GAME_MAX_TEXT_LENGTH).toBe(180);
    expect(GAME_MAX_FRAME_CHARS).toBe(4_096);
    expect(GAME_ALLOWED_ORIGINS).toEqual([
      "http://127.0.0.1:3002",
      "http://localhost:3002",
    ]);
  });
});

describe("parseGameFrame: accepted frames", () => {
  it("round-trips a context message", () => {
    expect(parse(context)).toEqual({ success: true, message: context });
  });

  it("round-trips a notify with an affectHint", () => {
    expect(parse(notify)).toEqual({ success: true, message: notify });
  });

  it("round-trips a reaction-only notify", () => {
    const silent = { ...notify, speak: false };
    expect(parse(silent)).toEqual({ success: true, message: silent });
  });

  it("rejects speak other than false, and speak false without an affectHint", () => {
    expect(parse({ ...notify, speak: true }).success).toBe(false);
    expect(parse({ ...notify, speak: "no" }).success).toBe(false);
    const { affectHint: _omit, ...bare } = notify;
    expect(parse({ ...bare, speak: false }).success).toBe(false);
  });

  it("round-trips a notify without an affectHint", () => {
    const { affectHint: _omit, ...bare } = notify;

    expect(parse(bare)).toEqual({ success: true, message: bare });
  });

  it("flattens whitespace in text to one line", () => {
    expect(parse({ ...notify, text: "  one\n\ttwo   three \r\n" })).toEqual({
      success: true,
      message: { ...notify, text: "one two three" },
    });
    expect(parse({ ...context, text: "a\nb" })).toEqual({
      success: true,
      message: { ...context, text: "a b" },
    });
  });

  it("accepts text of exactly the limit, counted in code points", () => {
    const text = "😀".repeat(GAME_MAX_TEXT_LENGTH);

    expect(text.length).toBe(GAME_MAX_TEXT_LENGTH * 2);
    expect(parse({ ...notify, text }).success).toBe(true);
  });

  it("accepts the edges of sentAt, id, ttlMs, and affectHint", () => {
    expect(parse({ ...notify, sentAt: 1 }).success).toBe(true);
    expect(parse({ ...notify, id: "a".repeat(64) }).success).toBe(true);
    expect(parse({ ...notify, id: "A.b_c:d-1" }).success).toBe(true);
    expect(parse({ ...notify, ttlMs: 1_000 }).success).toBe(true);
    expect(parse({ ...notify, ttlMs: 60_000 }).success).toBe(true);
    expect(parse({ ...notify, affectHint: "a" + "b".repeat(23) }).success).toBe(
      true,
    );
    expect(parse({ ...notify, affectHint: "very-happy" }).success).toBe(true);
  });

  it("never reads unknown extra fields", () => {
    const result = parse({
      ...notify,
      expressionId: "F03",
      extra: { a: 1 },
    });

    expect(result).toEqual({ success: true, message: notify });
    expect(JSON.stringify(result)).not.toContain("expressionId");
  });
});

describe("parseGameFrame: rejected frames", () => {
  it("rejects invalid JSON", () => {
    expect(rejected("{nope")).toMatch(/json/i);
  });

  it.each([[null], [[]], ["text"], [42], [true]])(
    "rejects a non-object frame %j",
    (frame) => {
      expect(rejected(JSON.stringify(frame))).toMatch(/object/i);
    },
  );

  it.each([
    [{ ...notify, type: "avatar:expression" }],
    [{ ...notify, type: "other" }],
    [{ ...notify, type: undefined }],
    [{ ...notify, type: 3 }],
  ])("rejects an unknown or missing type %j", (frame) => {
    expect(rejected(frame)).toMatch(/type/i);
  });

  it.each(["id", "sentAt", "urgency", "ttlMs", "text"])(
    "rejects a notify missing %s",
    (field) => {
      expect(rejected({ ...notify, [field]: undefined })).toContain(field);
    },
  );

  it.each(["key", "text"])("rejects a context missing %s", (field) => {
    expect(rejected({ ...context, [field]: undefined })).toContain(field);
  });

  it.each([
    ["id", 5],
    ["sentAt", "1700000000000"],
    ["urgency", 1],
    ["ttlMs", "8000"],
    ["text", 12],
    ["affectHint", 4],
  ])("rejects a notify whose %s has the wrong type", (field, value) => {
    expect(rejected({ ...notify, [field]: value })).toContain(field);
  });

  it("rejects an empty or whitespace-only text", () => {
    expect(rejected({ ...notify, text: "" })).toContain("text");
    expect(rejected({ ...notify, text: " \n\t " })).toContain("text");
    expect(rejected({ ...context, text: "  " })).toContain("text");
  });

  it("rejects text over the limit, counted in code points", () => {
    expect(
      rejected({ ...notify, text: "x".repeat(GAME_MAX_TEXT_LENGTH + 1) }),
    ).toContain("text");
    expect(
      rejected({ ...context, text: "😀".repeat(GAME_MAX_TEXT_LENGTH + 1) }),
    ).toContain("text");
  });

  it("rejects a context key other than state", () => {
    expect(rejected({ ...context, key: "inventory" })).toContain("key");
  });

  it.each(["", "a".repeat(65), "has space", "slash/id", "ünï"])(
    "rejects the notify id %j",
    (id) => {
      expect(rejected({ ...notify, id })).toContain("id");
    },
  );

  it.each([0, -5, 1.5, Number.MAX_SAFE_INTEGER + 2])(
    "rejects the sentAt %j",
    (sentAt) => {
      expect(rejected({ ...notify, sentAt })).toContain("sentAt");
    },
  );

  it("rejects a sentAt that serializes to null", () => {
    expect(rejected({ ...notify, sentAt: Number.NaN })).toContain("sentAt");
  });

  it("rejects an unknown urgency", () => {
    expect(rejected({ ...notify, urgency: "critical" })).toContain("urgency");
  });

  it.each([999, 60_001, 1_500.5, 0, -1])("rejects the ttlMs %j", (ttlMs) => {
    expect(rejected({ ...notify, ttlMs })).toContain("ttlMs");
  });

  it.each(["", "Happy", "1happy", "-sad", "a".repeat(25), "wow!", "a b"])(
    "rejects the affectHint %j",
    (affectHint) => {
      expect(rejected({ ...notify, affectHint })).toContain("affectHint");
    },
  );

  it("rejects a frame over the size limit", () => {
    const frame = JSON.stringify({ ...notify, pad: "x".repeat(5_000) });

    expect(frame.length).toBeGreaterThan(GAME_MAX_FRAME_CHARS);
    expect(rejected(frame)).toMatch(/too large/i);
  });

  it("accepts a frame of exactly the size limit", () => {
    const base = JSON.stringify({ ...notify, pad: "" });
    const frame = JSON.stringify({
      ...notify,
      pad: "x".repeat(GAME_MAX_FRAME_CHARS - base.length),
    });

    expect(frame.length).toBe(GAME_MAX_FRAME_CHARS);
    expect(parse(frame).success).toBe(true);
  });
});

describe("parseGameFrame: board frames", () => {
  // 16x16 with every cell character in use.
  const cells = ("012345678.F*".repeat(22) + "0123").slice(0, 256);
  const board = {
    type: "board",
    rev: 12,
    cols: 16,
    rows: 16,
    mines: 40,
    cells,
    status: "playing",
    pending: "D4",
  };

  it("round-trips a 16x16 frame under the frame cap", () => {
    const raw = JSON.stringify(board);

    expect(cells).toHaveLength(256);
    expect(raw.length).toBeLessThan(GAME_MAX_FRAME_CHARS);
    expect(parseGameFrame(raw)).toEqual({ success: true, view: board });
  });

  it("round-trips a frame without pending, and every status", () => {
    const { pending: _omit, ...bare } = board;

    expect(parse(bare)).toEqual({ success: true, view: bare });
    for (const status of ["won", "lost", "canceled"]) {
      expect(parse({ ...board, status })).toEqual({
        success: true,
        view: { ...board, status },
      });
    }
  });

  it("accepts the dimension edges and a pending cell in the last row and column", () => {
    const tiny = { ...board, cols: 1, rows: 1, mines: 0, cells: "." };
    expect(parse({ ...tiny, pending: "A1" })).toEqual({
      success: true,
      view: { ...tiny, pending: "A1" },
    });
    expect(
      parse({
        ...board,
        cols: 30,
        rows: 30,
        cells: ".".repeat(900),
        pending: "Z30",
      }).success,
    ).toBe(true);
    expect(
      parse({
        ...board,
        cols: 9,
        rows: 9,
        cells: ".".repeat(81),
        pending: "I9",
      }).success,
    ).toBe(true);
  });

  it("never reads unknown extra fields", () => {
    expect(parse({ ...board, secret: "mines" })).toEqual({
      success: true,
      view: board,
    });
  });

  it.each([cells.slice(1), cells + "."])(
    "rejects cells of the wrong length",
    (wrong) => {
      expect(rejected({ ...board, cells: wrong })).toContain("cells");
    },
  );

  it.each(["9", "f", "#", " ", "?"])(
    "rejects the unknown cell character %j",
    (char) => {
      expect(rejected({ ...board, cells: char + cells.slice(1) })).toContain(
        "cells",
      );
    },
  );

  it.each([
    ["cols", 0],
    ["cols", 31],
    ["rows", 0],
    ["rows", 31],
    ["cols", 2.5],
    ["rows", "16"],
  ])("rejects %s of %j", (field, value) => {
    expect(rejected({ ...board, [field]: value })).toContain(field);
  });

  it.each([-1, 257, 1.5, "40"])("rejects the mines %j", (mines) => {
    expect(rejected({ ...board, mines })).toContain("mines");
  });

  it.each([-1, 1.5, "12", undefined])("rejects the rev %j", (rev) => {
    expect(rejected({ ...board, rev })).toContain("rev");
  });

  it.each(["ready", "over", 1, undefined])(
    "rejects the status %j",
    (status) => {
      expect(rejected({ ...board, status })).toContain("status");
    },
  );

  it.each(["Q1", "A17", "A0", "d4", " D4", "D04", "4D", "", 7])(
    "rejects the pending %j off or not on the board",
    (pending) => {
      expect(rejected({ ...board, pending })).toContain("pending");
    },
  );

  it("rejects a pending in a column past Z on a wide board", () => {
    expect(
      rejected({
        ...board,
        cols: 30,
        rows: 30,
        cells: ".".repeat(900),
        pending: "AD1",
      }),
    ).toContain("pending");
  });
});

describe("parseGameFrame: hilo frames", () => {
  const turn = {
    type: "hilo",
    rev: 7,
    status: "playing",
    run: 2,
    left: 40,
    calls: 30,
    card: "7H",
    higher: 20,
    lower: 14,
    ifHigher: 180,
    ifLower: 243,
    rungs: [100, 160],
    banked: 350,
    trail: ["KS", "2D", "TC"],
  };
  const withPending = { ...turn, pending: "higher" };
  const reveal = (outcome: string) => ({
    ...withPending,
    drawn: "JC",
    outcome,
  });
  const banked = { ...turn, outcome: "banked" };

  it("round-trips a turn frame without and with pending", () => {
    expect(parse(turn)).toEqual({ success: true, view: turn });
    expect(parseGameFrame(JSON.stringify(withPending))).toEqual({
      success: true,
      view: withPending,
    });
  });

  it.each(["correct", "push", "bust"])(
    "round-trips a %s reveal frame whose card and drawn differ",
    (outcome) => {
      const frame = reveal(outcome);
      expect(parse(frame)).toEqual({ success: true, view: frame });
    },
  );

  it("round-trips a banked frame", () => {
    expect(parse(banked)).toEqual({ success: true, view: banked });
  });

  it("round-trips a last reveal that is over and a canceled frame", () => {
    const last = { ...reveal("bust"), status: "over" };
    expect(parse(last)).toEqual({ success: true, view: last });
    const canceled = { ...turn, status: "canceled" };
    expect(parse(canceled)).toEqual({ success: true, view: canceled });
  });

  it("accepts a fresh run with no rungs and no trail", () => {
    const fresh = { ...turn, rungs: [], trail: [] };
    expect(parse(fresh)).toEqual({ success: true, view: fresh });
  });

  it("never copies unknown fields", () => {
    expect(parse({ ...reveal("push"), secret: "deck" })).toEqual({
      success: true,
      view: reveal("push"),
    });
  });

  it("pins the base and the cap", () => {
    expect(HILO_BASE_POINTS).toBe(100);
    expect(HILO_MAX_POINTS).toBe(999_999_999);
  });

  it.each(["1S", "7X", "7h", "10H", "7", "", "7HH", " 7H", 7, null])(
    "rejects the card %j",
    (card) => {
      expect(rejected({ ...turn, card })).toContain("card");
    },
  );

  it.each(["1S", "10H", "", 7, null])("rejects the drawn %j", (drawn) => {
    expect(rejected({ ...reveal("correct"), drawn })).toContain("drawn");
  });

  it.each([["XX"], ["7h"], [7], ["KS", "bad"]])(
    "rejects the trail %j",
    (...trail) => {
      expect(rejected({ ...turn, trail })).toContain("trail");
    },
  );

  it("rejects a trail that is not an array", () => {
    expect(rejected({ ...turn, trail: "KS" })).toContain("trail");
  });

  it("rejects a trail or rungs over 51 entries", () => {
    expect(rejected({ ...turn, trail: Array(52).fill("KS") })).toContain(
      "trail",
    );
    expect(rejected({ ...turn, rungs: Array(52).fill(100) })).toContain(
      "rungs",
    );
  });

  it("rejects a frame with no calls", () => {
    const { calls: _calls, ...bare } = turn;
    expect(rejected(bare)).toContain("calls");
  });

  it("rejects a left over 51", () => {
    expect(rejected({ ...turn, left: 52 })).toContain("left");
  });

  it("rejects higher plus lower over left", () => {
    expect(rejected({ ...turn, left: 30 })).toContain("add up");
  });

  it("rejects a higher over left", () => {
    expect(rejected({ ...turn, left: 30, higher: 31, lower: 0 })).toContain(
      "higher must be",
    );
  });

  it.each([
    ["left", -1],
    ["left", 1.5],
    ["calls", -1],
    ["calls", 1.5],
    ["calls", 41],
    ["higher", -1],
    ["higher", 2.5],
    ["lower", -1],
    ["lower", "3"],
    ["rev", -1],
    ["rev", 1.5],
    ["banked", -1],
    ["banked", 1.5],
    ["ifHigher", -1],
    ["ifHigher", 1.5],
    ["ifLower", -1],
    ["ifLower", "2"],
    ["run", 0],
    ["run", -3],
    ["run", 1.5],
  ])("rejects %s of %j", (field, value) => {
    expect(rejected({ ...turn, [field]: value })).toContain(field);
  });

  it.each([-1, 1.5, "100", null])("rejects the rung %j", (rung) => {
    expect(rejected({ ...turn, rungs: [100, rung] })).toContain("rungs");
  });

  it.each(["ready", "won", 1, undefined])("rejects the status %j", (status) => {
    expect(rejected({ ...turn, status })).toContain("status");
  });

  it.each(["up", "Higher", "", 1, null])(
    "rejects the pending %j",
    (pending) => {
      expect(rejected({ ...turn, pending })).toContain("pending");
    },
  );

  it.each(["won", "Bust", "", 1, null])("rejects the outcome %j", (outcome) => {
    expect(rejected({ ...reveal("correct"), outcome })).toContain("outcome");
  });

  it("rejects a drawn without pending or without outcome", () => {
    expect(rejected({ ...turn, drawn: "JC", outcome: "correct" })).toContain(
      "drawn",
    );
    expect(rejected({ ...withPending, drawn: "JC" })).toContain("drawn");
  });

  it.each(["correct", "push", "bust"])(
    "rejects a %s outcome without drawn",
    (outcome) => {
      expect(rejected({ ...withPending, outcome })).toContain("drawn");
    },
  );

  it("rejects a banked frame with pending or drawn", () => {
    expect(rejected({ ...banked, pending: "higher" })).toContain("banked");
    expect(rejected({ ...banked, drawn: "JC" })).toContain("banked");
  });

  it("rejects a rung, ifHigher or ifLower over the cap", () => {
    const over = HILO_MAX_POINTS + 1;
    expect(rejected({ ...turn, rungs: [over] })).toContain("rungs");
    expect(rejected({ ...turn, ifHigher: over })).toContain("ifHigher");
    expect(rejected({ ...turn, ifLower: over })).toContain("ifLower");
    expect(
      parse({ ...turn, rungs: [HILO_MAX_POINTS], ifHigher: HILO_MAX_POINTS })
        .success,
    ).toBe(true);
  });

  it("rejects a banked total over 51 caps", () => {
    expect(rejected({ ...turn, banked: 51 * HILO_MAX_POINTS + 1 })).toContain(
      "banked",
    );
  });

  it("fits the largest valid frame in one frame", () => {
    const largest = {
      ...reveal("bust"),
      status: "over",
      run: Number.MAX_SAFE_INTEGER,
      rev: Number.MAX_SAFE_INTEGER,
      left: 51,
      calls: 51,
      higher: 26,
      lower: 25,
      ifHigher: HILO_MAX_POINTS,
      ifLower: HILO_MAX_POINTS,
      rungs: Array(51).fill(HILO_MAX_POINTS),
      banked: 51 * HILO_MAX_POINTS,
      trail: Array(51).fill("TC"),
    };
    const raw = JSON.stringify(largest);
    expect(raw.length).toBeLessThanOrEqual(GAME_MAX_FRAME_CHARS);
    expect(parseGameFrame(raw)).toEqual({ success: true, view: largest });
  });
});

describe("parseShowFrame", () => {
  const parseShow = (frame: unknown) =>
    parseShowFrame(typeof frame === "string" ? frame : JSON.stringify(frame));

  it("round-trips a line frame in both states", () => {
    for (const state of ["started", "over"] as const) {
      const frame = { type: "line", id: "task-1:3", state };
      expect(parseShow(frame)).toEqual({ success: true, frame });
    }
  });

  it("round-trips a show frame with both values", () => {
    for (const running of [true, false]) {
      const frame = { type: "show", running };
      expect(parseShow(frame)).toEqual({ success: true, frame });
    }
  });

  it("round-trips a floor frame with both values", () => {
    for (const busy of [true, false]) {
      const frame = { type: "floor", busy };
      expect(parseShow(frame)).toEqual({ success: true, frame });
    }
  });

  it("refuses a floor frame whose busy is not a boolean, by field name", () => {
    for (const frame of [
      { type: "floor", busy: "true" },
      { type: "floor", busy: 1 },
      { type: "floor", busy: null },
      { type: "floor" },
    ]) {
      expect(parseShow(frame), JSON.stringify(frame)).toEqual({
        success: false,
        reason: "busy must be a boolean",
      });
    }
  });

  it("fits a floor frame well inside the size cap", () => {
    const raw = JSON.stringify({ type: "floor", busy: false });
    expect(raw.length).toBeLessThan(SHOW_MAX_FRAME_CHARS);
    expect(parseShow(raw).success).toBe(true);
  });

  it("accepts an id of 1 and of 64 characters", () => {
    for (const id of ["a", "a".repeat(64)]) {
      expect(parseShow({ type: "line", id, state: "over" }).success).toBe(true);
    }
  });

  it("never copies unknown extra fields", () => {
    expect(
      parseShow({ type: "line", id: "x", state: "over", extra: 1 }),
    ).toEqual({
      success: true,
      frame: { type: "line", id: "x", state: "over" },
    });
    expect(parseShow({ type: "show", running: true, extra: 1 })).toEqual({
      success: true,
      frame: { type: "show", running: true },
    });
    expect(parseShow({ type: "floor", busy: true, extra: 1 })).toEqual({
      success: true,
      frame: { type: "floor", busy: true },
    });
  });

  it("rejects what is not a valid show frame", () => {
    const rejected: unknown[] = [
      "{not json",
      "[]",
      "null",
      "7",
      { type: "notify" },
      { type: "line", state: "over" },
      { type: "line", id: "", state: "over" },
      { type: "line", id: "a".repeat(65), state: "over" },
      { type: "line", id: "bad id", state: "over" },
      { type: "line", id: 5, state: "over" },
      { type: "line", id: "x", state: "paused" },
      { type: "line", id: "x" },
      { type: "show", running: "true" },
      { type: "show" },
    ];
    for (const frame of rejected) {
      expect(parseShow(frame).success, JSON.stringify(frame)).toBe(false);
    }
  });

  it("rejects a frame over the size cap", () => {
    const padded = JSON.stringify({
      type: "show",
      running: true,
      pad: "x".repeat(SHOW_MAX_FRAME_CHARS),
    });
    expect(parseShow(padded).success).toBe(false);
    expect(SHOW_MAX_FRAME_CHARS).toBe(128);
  });
});
