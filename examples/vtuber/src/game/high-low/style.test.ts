import { describe, expect, it } from "vitest";
import { HARU_HIGH_LOW_STYLE } from "../../app/lib/character";
import { HILO_BASE_POINTS } from "../protocol.ts";
import {
  HIGH_LOW_STYLE_DEFAULT_TALK_EVERY,
  HIGH_LOW_STYLE_MIN_BIG_POT,
  parseHighLowStyle,
  type HighLowStyle,
} from "./style.ts";

const valid: HighLowStyle = {
  digest: "Careful and chatty.",
  hesitationMs: 2500,
  closeMargin: 0.1,
  bigPot: 300,
  talkEvery: 2,
};

describe("parseHighLowStyle", () => {
  it("accepts a valid style and Haru's own", () => {
    expect(parseHighLowStyle(valid)).toEqual({ success: true, style: valid });
    expect(parseHighLowStyle(HARU_HIGH_LOW_STYLE)).toEqual({
      success: true,
      style: HARU_HIGH_LOW_STYLE,
    });
  });

  it("copies only the five fields", () => {
    const result = parseHighLowStyle({ ...valid, riskMargin: 0.1, extra: 1 });
    expect(result).toEqual({ success: true, style: valid });
  });

  it("accepts the bounds", () => {
    for (const edge of [
      { hesitationMs: 2000, closeMargin: 0, bigPot: HILO_BASE_POINTS },
      { hesitationMs: 3000, closeMargin: 0.3, bigPot: 1_000_000 },
      { digest: "x".repeat(200) },
    ]) {
      expect(parseHighLowStyle({ ...valid, ...edge }).success).toBe(true);
    }
  });

  it("copies a given talkEvery, and gives an omitted one 3", () => {
    expect(parseHighLowStyle({ ...valid, talkEvery: 1 })).toEqual({
      success: true,
      style: { ...valid, talkEvery: 1 },
    });
    const { talkEvery: _omitted, ...rest } = valid;
    expect(HIGH_LOW_STYLE_DEFAULT_TALK_EVERY).toBe(3);
    expect(parseHighLowStyle(rest)).toEqual({
      success: true,
      style: { ...valid, talkEvery: 3 },
    });
  });

  it.each([
    ["a zero", 0],
    ["a negative", -1],
    ["a fractional", 1.5],
    ["a string", "3"],
    ["a null", null],
  ])("rejects %s talkEvery with its reason", (_name, talkEvery) => {
    expect(parseHighLowStyle({ ...valid, talkEvery })).toEqual({
      success: false,
      reason: "high-low style talkEvery must be an integer of at least 1",
    });
  });

  // The style module imports nothing, so it keeps its own copy of the base.
  it("floors bigPot at the run's base points", () => {
    expect(HIGH_LOW_STYLE_MIN_BIG_POT).toBe(HILO_BASE_POINTS);
  });

  it.each([null, "style", 5, ["a"]])("rejects the non-object %j", (value) => {
    const result = parseHighLowStyle(value);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.reason).not.toBe("");
  });

  it.each([
    ["a missing digest", { digest: undefined }],
    ["a non-string digest", { digest: 5 }],
    ["an over-long digest", { digest: "x".repeat(201) }],
    ["a hesitation under 2000", { hesitationMs: 1999 }],
    ["a hesitation over 3000", { hesitationMs: 3001 }],
    ["a fractional hesitation", { hesitationMs: 2500.5 }],
    ["a string hesitation", { hesitationMs: "2500" }],
    ["a negative closeMargin", { closeMargin: -0.01 }],
    ["a closeMargin over 0.3", { closeMargin: 0.31 }],
    ["a NaN closeMargin", { closeMargin: Number.NaN }],
    ["a string closeMargin", { closeMargin: "0.1" }],
    ["a bigPot under the base points", { bigPot: HILO_BASE_POINTS - 1 }],
    ["a fractional bigPot", { bigPot: 300.5 }],
    ["an infinite bigPot", { bigPot: Number.POSITIVE_INFINITY }],
    ["a string bigPot", { bigPot: "300" }],
    ["a missing bigPot", { bigPot: undefined }],
  ])("rejects %s", (_name, patch) => {
    const result = parseHighLowStyle({ ...valid, ...patch });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.reason).not.toBe("");
  });
});
