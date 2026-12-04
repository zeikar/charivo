import { describe, expect, it } from "vitest";
import { agentEventInput, viewerChatInput } from "../../director/line-input";
import { createLineHints } from "./line-hints";

const SAD = { affect: "sad", intensity: 0.9 };

describe("createLineHints", () => {
  it("gives a line the hint of the event it is about, once", () => {
    const hints = createLineHints();
    hints.remember("Boom.", SAD);
    hints.start(agentEventInput("game", "Boom."));
    expect(hints.current()).toEqual(SAD);
    hints.start(agentEventInput("game", "Boom."));
    expect(hints.current()).toBeUndefined();
  });

  it("gives no hint to a line about anything else", () => {
    const hints = createLineHints();
    hints.remember("Boom.", SAD);
    hints.start(viewerChatInput("mika", "Boom."));
    expect(hints.current()).toBeUndefined();
    hints.start(agentEventInput("game", "Safe."));
    expect(hints.current()).toBeUndefined();
  });

  it("finds the hint of a text the line carries cleaned up", () => {
    const hints = createLineHints();
    hints.remember("  Boom,\n twice. ", SAD);
    hints.start(agentEventInput("game", "Boom, twice."));
    expect(hints.current()).toEqual(SAD);
  });

  it("forgets the oldest hints past twenty", () => {
    const hints = createLineHints();
    for (let i = 0; i <= 20; i++) hints.remember(`Move ${i}.`, SAD);
    hints.start(agentEventInput("game", "Move 0."));
    expect(hints.current()).toBeUndefined();
    hints.start(agentEventInput("game", "Move 20."));
    expect(hints.current()).toEqual(SAD);
  });
});
