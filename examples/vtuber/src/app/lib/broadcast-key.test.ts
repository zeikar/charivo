import { describe, expect, it } from "vitest";
import { broadcastKey } from "./broadcast-key";

type Press = Partial<Parameters<typeof broadcastKey>[0]>;

const press = (over: Press) =>
  broadcastKey({
    key: "b",
    code: "KeyB",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    isComposing: false,
    target: null,
    ...over,
  });

const inside = (selector: string) =>
  ({
    closest: (list: string) => (list.includes(selector) ? {} : null),
  }) as unknown as EventTarget;

describe("broadcastKey", () => {
  it.each([
    ["b", { key: "b" }],
    ["B", { key: "B" }],
    ["the B key on a Korean layout", { key: "ㅠ" }],
    ["b on a layout that has it elsewhere", { code: "KeyN" }],
    ["b on a button", { target: inside("button") }],
  ] as [string, Press][])("toggles on %s", (_, over) => {
    expect(press(over)).toBe("toggle");
  });

  it("exits on Escape", () => {
    expect(press({ key: "Escape", code: "Escape" })).toBe("exit");
  });

  it.each([
    ["another key", { key: "a", code: "KeyA" }],
    ["the B key on a Latin layout that has another letter there", { key: "x" }],
    ["a shortcut", { metaKey: true }],
    ["a control shortcut", { ctrlKey: true }],
    ["an option combination", { altKey: true }],
    ["a held key", { repeat: true }],
    ["a composing key", { isComposing: true }],
    ["typing in an input", { target: inside("input") }],
    ["typing in a select", { target: inside("select") }],
  ] as [string, Press][])("ignores %s", (_, over) => {
    expect(press(over)).toBeNull();
  });
});
