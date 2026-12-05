import { describe, expect, it } from "vitest";
import {
  createBoard,
  DIFFICULTIES,
  type BoardAction,
  type BoardEvent,
  type BoardObservation,
  type Difficulty,
} from "./minesweeper/board.ts";
import { analyze } from "./minesweeper/solver.ts";
import type { PlayStyle } from "./play-style.ts";
import { certainMove, guessCandidates } from "./player.ts";
import { GAME_MAX_TEXT_LENGTH, parseGameFrame } from "./protocol.ts";
import {
  BIG_CASCADE_CELLS,
  GATED_TTL_MS,
  guessIntent,
  guessPendingDraft,
  rankMoments,
  SPOKEN_TTL_MS,
  stateText,
  type BoardState,
  type Moment,
  type MoveFacts,
  type NotifyDraft,
  type RecentMove,
} from "./salience.ts";

const board: BoardState = {
  difficulty: "beginner",
  status: "playing",
  safeTotal: 71,
  safeLeft: 40,
  minesLeft: 8,
  guesses: 1,
};

const guess: MoveFacts = {
  kind: "guess",
  risk: 0.5,
  alternative: { col: 4, row: 3 },
  by: "llm",
  reason: "corners feel lucky",
  exact: true,
};
const certain: MoveFacts = {
  kind: "certain",
  risk: 0,
  by: "rule",
  reason: "proven safe",
  exact: true,
};

const opened = (cascade: number, col = 3, row = 3): BoardEvent => ({
  type: "opened",
  col,
  row,
  number: 0,
  cascade,
});

function moment(
  events: BoardEvent[],
  move: MoveFacts,
  state: Partial<BoardState> = {},
): Moment {
  return { events, move, board: { ...board, ...state } };
}

function notifyFrame(draft: NotifyDraft) {
  return parseGameFrame(
    JSON.stringify({ type: "notify", id: "n-1", sentAt: 1, ...draft }),
  );
}

function contextFrame(text: string) {
  return parseGameFrame(
    JSON.stringify({ type: "context", key: "state", text }),
  );
}

const style: PlayStyle = {
  digest: "Careful.",
  riskMargin: 0.05,
  hesitationMs: 2500,
  flagMines: true,
  skill: "expert",
  opening: "corner",
};

/** Plays a seeded board to its end with the rule pick, collecting every candidate. */
function playBoard(seed: number, difficulty: Difficulty) {
  const preset = DIFFICULTIES[difficulty];
  const game = createBoard({ ...preset, seed });
  const safeTotal = preset.cols * preset.rows - preset.mines;
  let guesses = 0;
  const all: { candidates: ReturnType<typeof rankMoments>; state: string }[] =
    [];
  const recent: RecentMove[] = [];

  const stateOf = (view: BoardObservation): BoardState => ({
    difficulty,
    status: view.status,
    safeTotal,
    safeLeft: safeTotal - view.cells.filter((c) => c.state === "open").length,
    minesLeft:
      view.mines - view.cells.filter((c) => c.state === "flagged").length,
    guesses,
  });

  const play = (action: BoardAction, move: MoveFacts) => {
    const result = game.apply(action);
    if (!result.ok) throw new Error(result.reason);
    recent.push({ action, kind: move.kind });
    const state = stateOf(game.view());
    all.push({
      candidates: rankMoments({ events: result.events, move, board: state }),
      state: stateText(state, recent),
    });
  };

  play(
    { type: "reveal", col: 0, row: 0 },
    { kind: "opening", risk: 0, by: "rule", reason: "opening", exact: true },
  );
  for (;;) {
    const view = game.view();
    if (view.status === "won" || view.status === "lost") break;
    const analysis = analyze(view);
    const move = certainMove(analysis, view, style);
    if (move) {
      play(move, { ...certain, exact: analysis.exact });
      continue;
    }
    const [best, next] = guessCandidates(analysis, view, style.riskMargin);
    guesses++;
    play(
      { type: "reveal", col: best.col, row: best.row },
      {
        kind: "guess",
        risk: best.risk,
        alternative: next && { col: next.col, row: next.row },
        by: "rule",
        reason: "lowest risk left",
        exact: analysis.exact,
      },
    );
  }
  return { all, status: game.view().status };
}

describe("rankMoments", () => {
  it("ranks boom, win, survived guess by risk, near win, cascade by size, then board start", () => {
    const top = (m: Moment) => rankMoments(m)[0].draft.text;
    const ordered = [
      moment([{ type: "boom", col: 3, row: 3 }], guess, { status: "lost" }),
      moment([opened(1), { type: "won" }], certain, {
        status: "won",
        safeLeft: 0,
      }),
      moment([opened(1)], { ...guess, risk: 0.5 }),
      moment([opened(1)], { ...guess, risk: 0.25 }),
      moment([opened(1)], certain, { safeLeft: 3 }),
      moment([opened(40)], certain),
      moment([opened(BIG_CASCADE_CELLS)], certain),
      moment([opened(20, 0, 0)], { ...certain, kind: "opening" }),
    ];
    const scored = ordered.map((m) => ({
      text: top(m),
      score: rankMoments(m)[0].score,
    }));
    const sorted = [...scored].sort((a, b) => b.score - a.score);
    expect(sorted.map((s) => s.text)).toEqual(scored.map((s) => s.text));
    expect(new Set(scored.map((s) => s.score)).size).toBe(scored.length);
  });

  it("puts the win above the guess that won it, and the guess above the near win it reached", () => {
    const won = rankMoments(
      moment([opened(1), { type: "won" }], guess, {
        status: "won",
        safeLeft: 0,
      }),
    );
    expect(won[0].draft.text).toMatch(/^That board is over: you won/);
    expect(won[1].draft.text).toMatch(/^You saw no safe cell/);

    const near = rankMoments(moment([opened(2)], guess, { safeLeft: 2 }));
    expect(near.map((c) => c.draft.text)).toEqual([
      expect.stringMatching(/^You saw no safe cell/),
      expect.stringMatching(/^You are close to winning/),
    ]);
  });

  it("yields nothing for a certain reveal or a flag", () => {
    expect(rankMoments(moment([opened(1)], certain))).toEqual([]);
    expect(
      rankMoments(moment([opened(BIG_CASCADE_CELLS - 1)], certain)),
    ).toEqual([]);
    expect(
      rankMoments(
        moment([{ type: "flagged", col: 1, row: 1, flagged: true }], {
          ...certain,
          risk: 1,
        }),
      ),
    ).toEqual([]);
  });

  it("fires the near win once, on the move that crosses three safe cells", () => {
    let nearWins = 0;
    for (let safeLeft = 10; safeLeft >= 1; safeLeft--) {
      const candidates = rankMoments(
        moment([opened(1)], certain, { safeLeft }),
      );
      nearWins += candidates.filter((c) =>
        c.draft.text.startsWith("You are close"),
      ).length;
    }
    expect(nearWins).toBe(1);
    // A cascade that jumps past the threshold still counts as the crossing.
    expect(
      rankMoments(moment([opened(6)], certain, { safeLeft: 2 })),
    ).toHaveLength(1);
  });

  it("gates the end lines and a big cascade's line, which alone are high and live GATED_TTL_MS", () => {
    const won = { status: "won", safeLeft: 0 } as const;
    const cases: [Moment, (string | undefined)[]][] = [
      [
        moment([{ type: "boom", col: 3, row: 3 }], guess, { status: "lost" }),
        ["end"],
      ],
      [moment([opened(1), { type: "won" }], guess, won), ["end", undefined]],
      // On the winning move the cascade's line is not the one waited for.
      [moment([opened(30), { type: "won" }], guess, won), ["end", undefined]],
      [moment([opened(30), { type: "won" }], certain, won), ["end", undefined]],
      [moment([opened(30)], guess), ["move"]],
      [moment([opened(30)], certain), ["move"]],
      [moment([opened(30, 0, 0)], { ...certain, kind: "opening" }), ["move"]],
      [moment([opened(30)], certain, { safeLeft: 2 }), ["move"]],
      [moment([opened(30)], guess, { safeLeft: 2 }), ["move", undefined]],
      [moment([opened(1)], guess), [undefined]],
      [moment([opened(1)], certain, { safeLeft: 3 }), [undefined]],
      [moment([opened(5, 0, 0)], { ...certain, kind: "opening" }), [undefined]],
    ];
    expect(SPOKEN_TTL_MS).toBe(20_000);
    for (const [m, gates] of cases) {
      const candidates = rankMoments(m);
      expect(candidates.map((c) => c.gate)).toEqual(gates);
      for (const { gate, draft } of candidates) {
        expect(draft.speak).toBeUndefined();
        expect(gate === "end").toBe(
          draft.text.startsWith("That board is over"),
        );
        if (gate === undefined) {
          expect(draft.urgency).not.toBe("high");
          expect(draft.ttlMs).toBe(SPOKEN_TTL_MS);
        } else {
          expect(draft.urgency).toBe("high");
          expect(draft.ttlMs).toBe(GATED_TTL_MS);
        }
      }
    }
  });

  it("words the boom and the win as news about the board that ended", () => {
    const [boom] = rankMoments(
      moment([{ type: "boom", col: 3, row: 3 }], guess, { status: "lost" }),
    );
    expect(boom.draft).toMatchObject({ urgency: "high", affectHint: "sad" });
    expect(boom.draft.text).toBe(
      "That board is over: you saw no safe cell, took D4 over E4 on a coin flip (corners feel lucky), and hit a mine.",
    );
    const [win] = rankMoments(
      moment([opened(1), { type: "won" }], certain, {
        status: "won",
        safeLeft: 0,
        guesses: 2,
      }),
    );
    expect(win.draft).toMatchObject({ urgency: "high", affectHint: "happy" });
    expect(win.draft.text).toBe(
      "That board is over: you won your beginner board with 2 guesses.",
    );
  });

  it("tells one self-contained second-person story per guess", () => {
    const [result] = rankMoments(moment([opened(23)], guess));
    expect(result.gate).toBe("move");
    expect(result.draft).toMatchObject({
      urgency: "high",
      affectHint: "relieved",
    });
    expect(result.draft.text).toBe(
      "You saw no safe cell and took D4 over E4 on a coin flip (corners feel lucky): safe, and it opened 23 cells.",
    );
  });

  it("words the risk only when the analysis is exact", () => {
    const text = (move: Partial<MoveFacts>) =>
      rankMoments(moment([opened(1)], { ...guess, ...move }))[0].draft.text;
    expect(text({ risk: 0.5 })).toContain("on a coin flip");
    expect(text({ risk: 0.25 })).toContain(
      "about a one in four chance of a mine",
    );
    const heuristic = text({ risk: 0.25, exact: false });
    expect(heuristic).toBe(
      "You saw no safe cell and took D4 over E4 (corners feel lucky): safe.",
    );
  });

  it("merges the near win into a big cascade's line, for a certain move and an opening", () => {
    const cases: [BoardEvent, MoveFacts, string, number, string?][] = [
      [
        opened(30),
        certain,
        "You opened D4 and it cleared 30 cells at once, and you are close to winning: only 2 safe cells left.",
        33,
        "happy",
      ],
      [
        opened(30, 0, 0),
        { ...certain, kind: "opening" },
        "You started a new beginner board at A1, opening 30 cells, and you are close to winning: only 2 safe cells left.",
        10,
      ],
    ];
    for (const [event, move, text, score, affectHint] of cases) {
      const ranked = rankMoments(moment([event], move, { safeLeft: 2 }));
      expect(ranked).toHaveLength(1);
      expect(ranked[0].score).toBe(score);
      expect(ranked[0].draft.text).toBe(text);
      expect(ranked[0].gate).toBe("move");
      expect(ranked[0].draft.urgency).toBe("high");
      expect(ranked[0].draft.ttlMs).toBe(GATED_TTL_MS);
      expect(ranked[0].draft.affectHint).toBe(affectHint);
    }
  });

  it("leaves the near win alone below the cascade threshold", () => {
    const ranked = rankMoments(
      moment([opened(BIG_CASCADE_CELLS - 1)], certain, { safeLeft: 3 }),
    );
    expect(ranked.map((c) => c.draft.text)).toEqual([
      "You are close to winning: only 3 safe cells left on this board.",
    ]);
  });

  it("carries the reason only for an LLM pick", () => {
    const text = (by: MoveFacts["by"]) =>
      rankMoments(moment([opened(1)], { ...guess, by }))[0].draft.text;
    expect(text("llm")).toContain("(corners feel lucky)");
    expect(text("rule")).not.toContain("corners");
    expect(text("fallback")).not.toContain("corners");
  });
});

describe("guessPendingDraft", () => {
  it("is a face-only reflex", () => {
    const draft = guessPendingDraft();
    expect(draft).toMatchObject({
      speak: false,
      affectHint: "nervous",
      ttlMs: 3_000,
      // What she sees, not what the board allows: a lower skill may have
      // missed a provable cell.
      text: "You see no safe cell and must guess.",
    });
    expect(notifyFrame(draft).success).toBe(true);
  });
});

describe("guessIntent", () => {
  const cell = { col: 3, row: 3 };

  it("is the gated, spoken, second-person announcement of the cell and the alternative", () => {
    const intent = guessIntent(cell, guess);
    expect(GATED_TTL_MS).toBe(10_000);
    expect(intent.gate).toBe("move");
    expect(intent.draft).toEqual({
      urgency: "high",
      ttlMs: GATED_TTL_MS,
      affectHint: "nervous",
      text: "You see no safe cell and will take D4 over E4 on a coin flip (corners feel lucky).",
    });
    expect(notifyFrame(intent.draft).success).toBe(true);
  });

  it("states no outcome", () => {
    const { text } = guessIntent(cell, guess).draft;
    expect(text).not.toMatch(/\bhit\b|opened|: safe|boom/i);
  });

  it("words the odds only when the analysis is exact", () => {
    const text = (move: Partial<MoveFacts>) =>
      guessIntent(cell, { ...guess, ...move }).draft.text;
    expect(text({ risk: 0.25 })).toContain(
      "about a one in four chance of a mine",
    );
    expect(text({ risk: 0.25, exact: false })).toBe(
      "You see no safe cell and will take D4 over E4 (corners feel lucky).",
    );
  });

  it("carries the reason only for an LLM pick", () => {
    const text = (by: MoveFacts["by"]) =>
      guessIntent(cell, { ...guess, by }).draft.text;
    expect(text("llm")).toContain("(corners feel lucky)");
    expect(text("rule")).not.toContain("corners");
    expect(text("fallback")).not.toContain("corners");
  });
});

describe("stateText", () => {
  it("summarises the board in the second person with the last moves", () => {
    const text = stateText({ ...board, guesses: 2 }, [
      { action: { type: "reveal", col: 0, row: 0 }, kind: "opening" },
      { action: { type: "flag", col: 1, row: 1 }, kind: "certain" },
      { action: { type: "reveal", col: 2, row: 2 }, kind: "certain" },
      { action: { type: "reveal", col: 3, row: 3 }, kind: "guess" },
    ]);
    expect(text).toBe(
      "You are playing your beginner board: 43% cleared, 8 mines left, 2 guesses so far. Your last moves: flagged B2, opened C3, guessed D4.",
    );
  });

  it("says how a board ended", () => {
    expect(stateText({ ...board, status: "won", safeLeft: 0 }, [])).toBe(
      "You won your beginner board with one guess.",
    );
    expect(stateText({ ...board, status: "lost" }, [])).toBe(
      "You lost your beginner board to a mine at 43% cleared, with one guess.",
    );
  });
});

describe("text bounds", () => {
  const longest = { col: 15, row: 15 }; // P16
  const astralReason = "\u{1F3B2}".repeat(60);
  const intermediate: Partial<BoardState> = {
    difficulty: "intermediate",
    safeTotal: 216,
    minesLeft: 40,
    guesses: 999,
  };
  const risks = [0.05, 0.12, 0.25, 0.5, 0.7];

  it("keeps every draft within the frame's text cap", () => {
    const drafts: NotifyDraft[] = [guessPendingDraft()];
    for (const risk of risks) {
      for (const exact of [true, false]) {
        const move: MoveFacts = {
          ...guess,
          risk,
          exact,
          alternative: { col: 14, row: 15 },
          reason: astralReason,
        };
        const at = longest;
        const moments = [
          moment([{ type: "boom", ...at }], move, {
            ...intermediate,
            status: "lost",
          }),
          moment([opened(1, at.col, at.row), { type: "won" }], move, {
            ...intermediate,
            status: "won",
            safeLeft: 0,
          }),
          moment([opened(200, at.col, at.row)], move, {
            ...intermediate,
            safeLeft: 3,
          }),
          moment([opened(200, at.col, at.row)], certain, intermediate),
          moment(
            [opened(200, at.col, at.row)],
            { ...certain, kind: "opening" },
            intermediate,
          ),
          moment([opened(200, at.col, at.row)], certain, {
            ...intermediate,
            safeLeft: 3,
          }),
          moment(
            [opened(200, at.col, at.row)],
            { ...certain, kind: "opening" },
            { ...intermediate, safeLeft: 3 },
          ),
        ];
        drafts.push(guessIntent(at, move).draft);
        drafts.push(...moments.flatMap(rankMoments).map((c) => c.draft));
      }
    }
    expect(drafts.length).toBeGreaterThan(60);
    for (const draft of drafts) {
      expect(notifyFrame(draft), draft.text).toMatchObject({ success: true });
    }
  });

  it("keeps every state line within the cap", () => {
    const moves: RecentMove[] = [
      { action: { type: "reveal", ...longest }, kind: "guess" },
      { action: { type: "flag", ...longest }, kind: "certain" },
      { action: { type: "reveal", ...longest }, kind: "certain" },
    ];
    for (const status of ["playing", "won", "lost"] as const) {
      const text = stateText({ ...board, ...intermediate, status }, moves);
      expect(contextFrame(text), text).toMatchObject({ success: true });
    }
  });

  it("keeps the merged cascade line within the cap in the longest case", () => {
    const merged = (move: MoveFacts) =>
      rankMoments(
        moment([opened(200, longest.col, longest.row)], move, {
          ...intermediate,
          safeLeft: 3,
        }),
      );
    for (const move of [certain, { ...certain, kind: "opening" as const }]) {
      const ranked = merged(move);
      expect(ranked).toHaveLength(1);
      const { draft } = ranked[0];
      expect(draft.text).toContain("200 cells");
      expect(draft.text).toContain("only 3 safe cells left");
      expect(notifyFrame(draft)).toMatchObject({ success: true });
      expect([...draft.text].length).toBeLessThanOrEqual(GAME_MAX_TEXT_LENGTH);
    }
  });

  it("drops the reason clause rather than lose an over-long announcement", () => {
    const { draft } = guessIntent(longest, {
      ...guess,
      risk: 0.25,
      alternative: { col: 14, row: 15 },
      reason: "\u{1F3B2}".repeat(300),
    });
    expect(notifyFrame(draft)).toMatchObject({ success: true });
    expect(draft.text).toBe(
      "You see no safe cell and will take P16 over O16 with about a one in four chance of a mine.",
    );
  });

  it("drops the reason clause rather than lose an over-long boom", () => {
    const [boom] = rankMoments(
      moment(
        [{ type: "boom", ...longest }],
        {
          ...guess,
          risk: 0.25,
          alternative: { col: 14, row: 15 },
          reason: "\u{1F4A3}".repeat(120),
        },
        { ...intermediate, status: "lost" },
      ),
    );
    expect(notifyFrame(boom.draft)).toMatchObject({ success: true });
    expect(boom.draft.urgency).toBe("high");
    expect(boom.draft.text).toBe(
      "That board is over: you saw no safe cell, took P16 over O16 with about a one in four chance of a mine, and hit a mine.",
    );
    expect([...boom.draft.text].length).toBeLessThanOrEqual(
      GAME_MAX_TEXT_LENGTH,
    );
  });
});

describe("seeded boards end to end", () => {
  it("fires the near win at most once, high only on a gated line, one end line, and every frame parses", () => {
    const outcomes = new Set<string>();
    for (let seed = 1; seed <= 24; seed++) {
      for (const difficulty of ["beginner", "intermediate"] as const) {
        const { all, status } = playBoard(seed, difficulty);
        outcomes.add(status);
        const candidates = all.flatMap((m) => m.candidates);
        expect(
          candidates.filter((c) => c.draft.text.startsWith("You are close"))
            .length,
        ).toBeLessThanOrEqual(1);
        for (const c of candidates) {
          expect(c.draft.urgency === "high").toBe(c.gate !== undefined);
        }
        expect(candidates.filter((c) => c.gate === "end").length).toBe(
          status === "lost" || status === "won" ? 1 : 0,
        );
        for (const { draft } of candidates) {
          expect(notifyFrame(draft), draft.text).toMatchObject({
            success: true,
          });
        }
        for (const { state } of all) {
          expect(contextFrame(state), state).toMatchObject({ success: true });
        }
      }
    }
    // The seeds cover both endings.
    expect(outcomes).toEqual(new Set(["won", "lost"]));
  });
});
