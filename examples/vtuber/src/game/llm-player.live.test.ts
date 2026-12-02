// Live check, off by default: one real guess decision from the LLM player on a
// canned two-candidate board. It is one paid request and is never retried.
//
//   env -u OPENAI_API_KEY RUN_VTUBER_LIVE=1 \
//     node --env-file=examples/vtuber/.env.local \
//     node_modules/vitest/vitest.mjs run \
//     examples/vtuber/src/game/llm-player.live.test.ts
import { describe, expect, it } from "vitest";
import { HARU_PLAY_STYLE } from "../app/lib/character";
import type { BoardObservation, CellView } from "./minesweeper/board.ts";
import { createLlmPlayer } from "./llm-player.ts";
import { createRulePlayer } from "./player.ts";

const live =
  process.env.RUN_VTUBER_LIVE === "1" && !!process.env.OPENAI_API_KEY;

// 4x4, every cell open with a 1 except C3 and D4, which are near-tied guesses.
const COLS = 4;
const C3 = 2 * COLS + 2;
const D4 = 3 * COLS + 3;
const cells = Array.from(
  { length: COLS * COLS },
  (_, i): CellView =>
    i === C3 || i === D4 ? { state: "hidden" } : { state: "open", number: 1 },
);
const view: BoardObservation = {
  cols: COLS,
  rows: COLS,
  mines: 1,
  status: "playing",
  revision: 9,
  cells,
};

describe.skipIf(!live)("LLM player (live)", () => {
  it("makes one real decision among the candidates", async () => {
    const player = createLlmPlayer({
      apiKey: process.env.OPENAI_API_KEY ?? "",
      fetch: globalThis.fetch,
      rule: createRulePlayer(HARU_PLAY_STYLE),
      style: HARU_PLAY_STYLE,
      processBudget: { calls: 0 },
    });
    const decision = await player.decide(
      {
        view,
        analysis: {
          safe: [],
          mines: [],
          risk: new Map([
            [C3, 0.48],
            [D4, 0.52],
          ]),
          exact: true,
        },
        revision: 9,
      },
      { signal: new AbortController().signal, deadlineAt: Date.now() + 6_000 },
    );
    console.log("LLM player decision:", JSON.stringify(decision));
    console.log("LLM player usage:", JSON.stringify(player.usage()));

    expect(decision.by).toBe("llm");
    expect([
      { type: "reveal", col: 2, row: 2 },
      { type: "reveal", col: 3, row: 3 },
    ]).toContainEqual(decision.action);
    expect(player.usage().llmCalls).toBe(1);
    expect(player.usage().tokens).toBeGreaterThan(0);
  }, 15_000);
});
