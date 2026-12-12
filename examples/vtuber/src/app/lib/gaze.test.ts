import { describe, expect, it } from "vitest";
import type { DirectorLogEntry, Line } from "../../director";
import {
  createGazeTracker,
  gazeTarget,
  gazeToward,
  type GazeInput,
  type GazeScene,
} from "./gaze";

const look = (scene: Partial<GazeScene>) =>
  gazeTarget({
    phase: "silent",
    source: null,
    elapsedMs: 0,
    sinceSuperChatMs: Infinity,
    ...scene,
  }).kind;

describe("gazeTarget", () => {
  it.each<[string, Partial<GazeScene>, string]>([
    [
      "reads the chat it answers",
      { phase: "thinking", source: "chat" },
      "chat",
    ],
    [
      "answers a chat to the viewers",
      { phase: "speaking", source: "chat" },
      "camera",
    ],
    [
      "glances back at the chat it answers",
      { phase: "speaking", source: "chat", elapsedMs: 4_500 },
      "chat",
    ],
    [
      "opens a segment to the viewers",
      { phase: "thinking", source: "segment" },
      "camera",
    ],
    [
      "talks about its own play to the viewers",
      { phase: "speaking", source: "agent" },
      "camera",
    ],
    ["glances at the chat while silent", { elapsedMs: 1_500 }, "chat"],
    ["looks at the viewers while silent", {}, "camera"],
    [
      "glances at a super chat as it arrives",
      { phase: "speaking", source: "segment", sinceSuperChatMs: 500 },
      "chat",
    ],
  ])("%s", (_, scene, expected) => {
    expect(look(scene)).toBe(expected);
  });
});

/** Steps a tracker through a show; every step is one second later. */
function follow(...inputs: Partial<GazeInput>[]) {
  const tracker = createGazeTracker();
  return inputs.map(
    (input, i) =>
      tracker.step(10_000 + i * 1_000, {
        line: null,
        speaking: false,
        entries: [],
        ...input,
      }).kind,
  );
}

const line = (id: string, source: Line["source"]) => ({ id, source }) as Line;

describe("createGazeTracker", () => {
  it("reads a chat until it answers, and is done once the audio ends", () => {
    const chat = line("1", "chat");
    expect(
      follow(
        { line: chat },
        { line: chat },
        { line: chat, speaking: true },
        // The line is still in flight, but its audio is over.
        { line: chat },
      ),
    ).toEqual(["chat", "chat", "camera", "camera"]);
  });

  it("reads the next chat after one that was cut before it was spoken", () => {
    expect(
      follow({ line: line("1", "chat") }, {}, { line: line("2", "chat") }),
    ).toEqual(["chat", "camera", "chat"]);
  });

  it("times the glances of a line from when it is spoken", () => {
    const tracker = createGazeTracker();
    const at = (now: number, speaking: boolean) =>
      tracker.step(now, {
        line: line("1", "chat"),
        speaking,
        entries: [],
      }).kind;
    expect(at(0, false)).toBe("chat");
    expect(at(3_300, true)).toBe("camera");
    expect(at(7_300, true)).toBe("camera");
    expect(at(7_700, true)).toBe("chat");
  });

  it("glances at a super chat as it arrives", () => {
    const entries = [
      {
        kind: "decision",
        at: 11_000,
        event: { kind: "chat", viewer: "Yui", text: "hi", highlighted: true },
      } as unknown as DirectorLogEntry,
    ];
    const talk = { line: line("1", "segment"), speaking: true };
    expect(
      follow(
        talk,
        { ...talk, entries },
        { ...talk, entries },
        { ...talk, entries },
      ),
    ).toEqual(["camera", "chat", "chat", "camera"]);
  });

  it("keeps each look for a moment", () => {
    const tracker = createGazeTracker();
    const chat = line("1", "chat");
    const at = (now: number, l: Line | null) =>
      tracker.step(now, { line: l, speaking: false, entries: [] }).kind;
    expect(at(0, chat)).toBe("chat");
    expect(at(600, null)).toBe("chat");
    expect(at(700, null)).toBe("camera");
  });
});

describe("gazeToward", () => {
  const eyes = { x: 500, y: 500 };

  it.each([
    ["the eyes themselves", { x: 500, y: 500 }, { x: 0, y: 0 }],
    ["up and to the right", { x: 700, y: 300 }, { x: 0.425, y: 0.425 }],
    ["the far left, at most", { x: -5_000, y: 500 }, { x: -0.85, y: 0 }],
    ["the far bottom, at most", { x: 500, y: 5_000 }, { x: 0, y: -0.85 }],
  ])("turns toward %s", (_, target, gaze) => {
    const { x, y } = gazeToward(eyes, target, 400);
    expect(x).toBeCloseTo(gaze.x);
    expect(y).toBeCloseTo(gaze.y);
  });
});
