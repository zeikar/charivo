import { describe, expect, it, vi } from "vitest";
import {
  cellLabel,
  type BoardAction,
  type BoardObservation,
  type CellView,
} from "./minesweeper/board.ts";
import type { Analysis } from "./minesweeper/solver.ts";
import type { PlayStyle } from "./play-style.ts";
import {
  certainMove,
  createHybridPlayer,
  createRulePlayer,
  defaultShouldUseLlm,
  guessCandidates,
  type GuessCandidate,
  type MinesweeperPlayer,
  type Observation,
  type PlayerDecision,
} from "./player.ts";

const COLS = 4;

const flagsOn: PlayStyle = {
  digest: "Careful.",
  riskMargin: 0.1,
  hesitationMs: 2500,
  flagMines: true,
  skill: "expert",
  opening: "corner",
};
const flagsOff: PlayStyle = { ...flagsOn, flagMines: false };

const index = (label: string) =>
  (Number(label.slice(1)) - 1) * COLS + label.charCodeAt(0) - 65;

/**
 * A 4x4 observation in playing state. `risk` lists every hidden unflagged
 * cell by label; `flagged` cells are flagged; every other cell is open.
 */
function observe(spec: {
  risk: Record<string, number>;
  safe?: string[];
  mines?: string[];
  flagged?: string[];
}): Observation<BoardObservation> {
  const flagged = new Set((spec.flagged ?? []).map(index));
  const hidden = new Set(Object.keys(spec.risk).map(index));
  const cells = Array.from({ length: COLS * COLS }, (_, i): CellView => {
    if (flagged.has(i)) return { state: "flagged" };
    if (hidden.has(i)) return { state: "hidden" };
    return { state: "open", number: 1 };
  });
  const analysis: Analysis = {
    safe: (spec.safe ?? []).map(index).sort((a, b) => a - b),
    mines: (spec.mines ?? []).map(index).sort((a, b) => a - b),
    risk: new Map(Object.entries(spec.risk).map(([l, p]) => [index(l), p])),
    exact: true,
  };
  const view: BoardObservation = {
    cols: COLS,
    rows: COLS,
    mines: 3,
    status: "playing",
    revision: 7,
    cells,
  };
  return { view, analysis, revision: 7 };
}

const labels = (candidates: GuessCandidate[]) =>
  candidates.map((c) => cellLabel(c.col, c.row));

const at = (label: string) => ({
  col: label.charCodeAt(0) - 65,
  row: Number(label.slice(1)) - 1,
});

const decideOptions = () => ({
  signal: new AbortController().signal,
  deadlineAt: 10_000,
});

function scripted(decision: PlayerDecision<BoardAction>) {
  const decide = vi.fn(async () => decision);
  const player: MinesweeperPlayer = { decide };
  return { player, decide };
}

describe("certainMove", () => {
  it("reveals a proven safe cell before flagging a mine", () => {
    const obs = observe({
      risk: { A1: 1, C2: 0, D4: 0.5 },
      safe: ["C2"],
      mines: ["A1"],
    });
    expect(certainMove(obs.analysis, obs.view, flagsOn)).toEqual({
      type: "reveal",
      ...at("C2"),
    });
  });

  it("flags a proven mine only when the style flags mines", () => {
    const obs = observe({ risk: { A1: 1, C2: 0.4, D4: 0.5 }, mines: ["A1"] });
    expect(certainMove(obs.analysis, obs.view, flagsOn)).toEqual({
      type: "flag",
      ...at("A1"),
    });
    expect(certainMove(obs.analysis, obs.view, flagsOff)).toBeNull();
  });

  it("skips a proven mine that is already flagged", () => {
    const flaggedOnly = observe({
      risk: { C2: 0.4, D4: 0.5 },
      mines: ["A1"],
      flagged: ["A1"],
    });
    expect(
      certainMove(flaggedOnly.analysis, flaggedOnly.view, flagsOn),
    ).toBeNull();

    const both = observe({
      risk: { B1: 1, C2: 0.4, D4: 0.5 },
      mines: ["A1", "B1"],
      flagged: ["A1"],
    });
    expect(certainMove(both.analysis, both.view, flagsOn)).toEqual({
      type: "flag",
      ...at("B1"),
    });
  });

  it("returns nothing on a pure guess", () => {
    const obs = observe({ risk: { C2: 0.4, D4: 0.5 } });
    expect(certainMove(obs.analysis, obs.view, flagsOn)).toBeNull();
  });
});

describe("guessCandidates", () => {
  it("keeps cells within the margin, lowest first, ties in label order", () => {
    // B1 is index 1 and A2 index 4: index order and label order differ.
    const obs = observe({ risk: { B1: 0.2, A2: 0.2, C3: 0.25, D4: 0.31 } });
    expect(labels(guessCandidates(obs.analysis, obs.view, 0.1))).toEqual([
      "A2",
      "B1",
      "C3",
    ]);
    expect(labels(guessCandidates(obs.analysis, obs.view, 0))).toEqual([
      "A2",
      "B1",
    ]);
  });

  it("offers at most four", () => {
    const obs = observe({
      risk: { A1: 0.3, B1: 0.3, C1: 0.3, D1: 0.3, A2: 0.3, B2: 0.3 },
    });
    expect(labels(guessCandidates(obs.analysis, obs.view, 0))).toEqual([
      "A1",
      "A2",
      "B1",
      "B2",
    ]);
  });

  it("never offers a proven mine, however high the other risks are", () => {
    const obs = observe({ risk: { A1: 1, C2: 0.9, D4: 0.92 }, mines: ["A1"] });
    const candidates = guessCandidates(obs.analysis, obs.view, 0.15);
    expect(labels(candidates)).toEqual(["C2", "D4"]);
    expect(candidates.map((c) => c.risk)).toEqual([0.9, 0.92]);
  });
});

describe("createRulePlayer", () => {
  it("takes the certain safe cell first", async () => {
    const obs = observe({
      risk: { A1: 1, C2: 0, D4: 0.1 },
      safe: ["C2"],
      mines: ["A1"],
    });
    await expect(
      createRulePlayer(flagsOn).decide(obs, decideOptions()),
    ).resolves.toEqual({
      action: { type: "reveal", ...at("C2") },
      reason: "proven safe",
      by: "rule",
    });
  });

  it("flags a proven mine with flags on and guesses past it with flags off", async () => {
    const obs = observe({ risk: { A1: 1, C2: 0.4, D4: 0.3 }, mines: ["A1"] });
    await expect(
      createRulePlayer(flagsOn).decide(obs, decideOptions()),
    ).resolves.toEqual({
      action: { type: "flag", ...at("A1") },
      reason: "proven mine",
      by: "rule",
    });
    await expect(
      createRulePlayer(flagsOff).decide(obs, decideOptions()),
    ).resolves.toEqual({
      action: { type: "reveal", ...at("D4") },
      reason: "lowest risk left",
      by: "rule",
    });
  });

  it("guesses the lowest risk with the label tie-break", async () => {
    const obs = observe({ risk: { B1: 0.2, A2: 0.2, D4: 0.5 } });
    const decision = await createRulePlayer(flagsOn).decide(
      obs,
      decideOptions(),
    );
    expect(decision.action).toEqual({ type: "reveal", ...at("A2") });
  });

  it("makes the same decision for the same observation", async () => {
    const player = createRulePlayer(flagsOn);
    const obs = observe({ risk: { B1: 0.2, A2: 0.2, C3: 0.25 } });
    const first = await player.decide(obs, decideOptions());
    const second = await player.decide(obs, decideOptions());
    expect(second).toEqual(first);
  });
});

describe("createHybridPlayer", () => {
  const llmDecision: PlayerDecision<BoardAction> = {
    action: { type: "reveal", ...at("D4") },
    reason: "a hunch",
    by: "llm",
  };

  function hybrid(style: PlayStyle, decision = llmDecision) {
    const llm = scripted(decision);
    const player = createHybridPlayer({
      rule: createRulePlayer(style),
      llm: llm.player,
      shouldUseLlm: defaultShouldUseLlm(style),
    });
    return { player, llmDecide: llm.decide };
  }

  it("does not call the LLM while a certain move exists", async () => {
    const { player, llmDecide } = hybrid(flagsOn);
    const safe = observe({ risk: { C2: 0, C3: 0.3, D4: 0.3 }, safe: ["C2"] });
    const mine = observe({ risk: { A1: 1, C3: 0.3, D4: 0.3 }, mines: ["A1"] });
    expect((await player.decide(safe, decideOptions())).by).toBe("rule");
    expect((await player.decide(mine, decideOptions())).action).toEqual({
      type: "flag",
      ...at("A1"),
    });
    expect(llmDecide).not.toHaveBeenCalled();
  });

  it("does not call the LLM with one candidate within the margin", async () => {
    const { player, llmDecide } = hybrid(flagsOn);
    const obs = observe({ risk: { C3: 0.2, D4: 0.5 } });
    const decision = await player.decide(obs, decideOptions());
    expect(decision).toMatchObject({
      action: { type: "reveal", ...at("C3") },
      by: "rule",
    });
    expect(llmDecide).not.toHaveBeenCalled();
  });

  it("calls the LLM once with two or more candidates within the margin", async () => {
    const { player, llmDecide } = hybrid(flagsOn);
    const obs = observe({ risk: { C3: 0.2, D4: 0.25 } });
    const options = decideOptions();
    await expect(player.decide(obs, options)).resolves.toBe(llmDecision);
    expect(llmDecide).toHaveBeenCalledTimes(1);
    expect(llmDecide).toHaveBeenCalledWith(obs, options);
  });

  it("calls the LLM once with flags off, a proven mine and two guesses", async () => {
    // The mine's risk of 1 lies within 0.15 of 0.9, so only the mine-set
    // exclusion keeps it out of the candidates.
    const style = { ...flagsOff, riskMargin: 0.15 };
    const { player, llmDecide } = hybrid(style);
    const obs = observe({ risk: { A1: 1, C2: 0.9, D4: 0.92 }, mines: ["A1"] });
    expect(
      labels(guessCandidates(obs.analysis, obs.view, style.riskMargin)),
    ).toEqual(["C2", "D4"]);
    expect(certainMove(obs.analysis, obs.view, style)).toBeNull();

    await expect(player.decide(obs, decideOptions())).resolves.toBe(
      llmDecision,
    );
    expect(llmDecide).toHaveBeenCalledTimes(1);
  });

  it("passes the by tag through unchanged", async () => {
    const fallback: PlayerDecision<BoardAction> = {
      ...llmDecision,
      by: "fallback",
    };
    const { player } = hybrid(flagsOn, fallback);
    const obs = observe({ risk: { C3: 0.2, D4: 0.25 } });
    expect((await player.decide(obs, decideOptions())).by).toBe("fallback");
  });
});
