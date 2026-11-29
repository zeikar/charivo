import { describe, expect, it } from "vitest";
import { createGameSim, type GameBeat } from "./sim";

function playLevel(level: number): GameBeat[] {
  const sim = createGameSim();
  sim.start(level);
  const beats: GameBeat[] = [];
  while (sim.isRunning()) beats.push(sim.step());
  return beats;
}

describe("createGameSim", () => {
  it("plays a level as a fixed script of 8 beats", () => {
    const beats = playLevel(1);
    expect(beats).toHaveLength(8);
    expect(beats.map((beat) => beat.progress.index)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(beats.every((beat) => beat.progress.total === 8)).toBe(true);
    expect(beats.map((beat) => beat.progress.finished)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it("has no randomness: two runs give identical beats", () => {
    expect(playLevel(2)).toEqual(playLevel(2));
  });

  it("carries the state text on every beat", () => {
    for (const beat of playLevel(3)) {
      expect(beat.stateText.length).toBeGreaterThan(0);
      expect(beat.progress.summary.length).toBeGreaterThan(0);
    }
  });

  it("carries five notification drafts with mixed urgencies, TTLs, and hints", () => {
    const drafts = playLevel(1).flatMap((beat) =>
      beat.notification ? [beat.notification] : [],
    );
    expect(drafts).toHaveLength(5);
    expect(drafts.filter((draft) => draft.speak === false)).toHaveLength(1);
    expect(new Set(drafts.map((draft) => draft.urgency)).size).toBeGreaterThan(
      1,
    );
    expect(new Set(drafts.map((draft) => draft.ttlMs)).size).toBeGreaterThan(1);
    expect(drafts.some((draft) => draft.affectHint === undefined)).toBe(true);
    expect(drafts.some((draft) => draft.affectHint !== undefined)).toBe(true);
    for (const draft of drafts) {
      expect(Object.keys(draft)).not.toContain("id");
      expect(Object.keys(draft)).not.toContain("sentAt");
    }
  });

  it("reports the level cleared on the last beat's draft", () => {
    const last = playLevel(2).at(-1);
    expect(last?.notification?.text.toLowerCase()).toContain("cleared");
  });

  it("differs between levels", () => {
    expect(playLevel(1)[0]?.stateText).not.toBe(playLevel(2)[0]?.stateText);
  });

  it("is idle until started and after the level ends", () => {
    const sim = createGameSim();
    expect(sim.isRunning()).toBe(false);
    sim.start(1);
    expect(sim.isRunning()).toBe(true);
    for (let i = 0; i < 8; i += 1) sim.step();
    expect(sim.isRunning()).toBe(false);
  });

  it("ends the level on stop() and the next step says no level is running", () => {
    const sim = createGameSim();
    sim.start(1);
    sim.step();
    sim.stop();
    expect(sim.isRunning()).toBe(false);
    const beat = sim.step();
    expect(beat.stateText.toLowerCase()).toContain("no level is running");
    expect(beat.notification).toBeUndefined();
  });

  it("never names an expression id or an avatar event", () => {
    for (const level of [1, 2, 3]) {
      for (const beat of playLevel(level)) {
        const all = JSON.stringify(beat);
        expect(all).not.toMatch(/F0\d/);
        expect(all).not.toContain("avatar:");
      }
    }
  });
});
