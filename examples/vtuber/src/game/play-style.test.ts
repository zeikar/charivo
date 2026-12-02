import { describe, expect, it } from "vitest";
import { HARU_PLAY_STYLE } from "../app/lib/character";
import { parsePlayStyle, type PlayStyle } from "./play-style";

const valid: PlayStyle = {
  digest: "Careful and chatty.",
  riskMargin: 0.1,
  hesitationMs: 2500,
  flagMines: true,
  opening: "corner",
  skill: "expert",
};

describe("parsePlayStyle", () => {
  it("accepts a valid style and Haru's own", () => {
    expect(parsePlayStyle(valid)).toEqual({ success: true, style: valid });
    expect(parsePlayStyle(HARU_PLAY_STYLE)).toEqual({
      success: true,
      style: HARU_PLAY_STYLE,
    });
  });

  it.each(["novice", "casual", "expert"] as const)(
    "accepts the %s skill",
    (skill) => {
      const style = { ...valid, skill };
      expect(parsePlayStyle(style)).toEqual({ success: true, style });
    },
  );

  it("accepts the bounds", () => {
    for (const edge of [
      { riskMargin: 0, hesitationMs: 2000 },
      { riskMargin: 0.15, hesitationMs: 3000 },
    ]) {
      expect(parsePlayStyle({ ...valid, ...edge }).success).toBe(true);
    }
  });

  it.each([
    ["a missing digest", { digest: undefined }],
    ["a non-string digest", { digest: 5 }],
    ["a negative riskMargin", { riskMargin: -0.01 }],
    ["a riskMargin over 0.15", { riskMargin: 0.16 }],
    ["a NaN riskMargin", { riskMargin: Number.NaN }],
    ["a string riskMargin", { riskMargin: "0.1" }],
    ["a hesitation under 2000", { hesitationMs: 1999 }],
    ["a hesitation over 3000", { hesitationMs: 3001 }],
    ["a fractional hesitation", { hesitationMs: 2500.5 }],
    ["a non-boolean flagMines", { flagMines: "yes" }],
    ["an unknown opening", { opening: "edge" }],
    ["a missing opening", { opening: undefined }],
    ["an unknown skill", { skill: "master" }],
    ["a non-string skill", { skill: ["novice"] }],
    ["a missing skill", { skill: undefined }],
  ])("rejects %s", (_name, patch) => {
    const result = parsePlayStyle({ ...valid, ...patch });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.reason).not.toBe("");
  });

  it("counts the digest cap in code points, not UTF-16 units", () => {
    const atCap = "😀".repeat(200);
    expect(atCap.length).toBe(400);
    expect(parsePlayStyle({ ...valid, digest: atCap }).success).toBe(true);
    expect(parsePlayStyle({ ...valid, digest: atCap + "a" }).success).toBe(
      false,
    );
  });

  it.each([["x"], [null], [undefined], [[]], [42]])(
    "rejects the non-object %j",
    (value) => {
      expect(parsePlayStyle(value).success).toBe(false);
    },
  );

  it("ignores unknown fields", () => {
    const result = parsePlayStyle({
      ...valid,
      extra: "x",
      __proto__: { a: 1 },
    });
    expect(result).toEqual({ success: true, style: valid });
  });
});
