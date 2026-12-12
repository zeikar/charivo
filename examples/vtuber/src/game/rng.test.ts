import { describe, expect, it } from "vitest";
import { createRng } from "./rng.ts";

describe("createRng", () => {
  it("repeats for one seed and stays in [0, 1)", () => {
    const a = createRng(7);
    const b = createRng(7);
    const seq = Array.from({ length: 50 }, () => a());
    expect(seq).toEqual(Array.from({ length: 50 }, () => b()));
    expect(seq.every((n) => n >= 0 && n < 1)).toBe(true);
    expect(createRng(8)()).not.toBe(createRng(7)());
  });
});
