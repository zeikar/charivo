// Minesweeper as a game module: one board per task, started by
// "start board <difficulty>" with one play-style data part.
import type { GameModule } from "../brain.ts";
import { createMatch } from "../match.ts";
import type { MatchResult, MatchSeat } from "../match.ts";
import { parsePlayStyle } from "../play-style.ts";
import type { PlayStyle } from "../play-style.ts";
import type { Difficulty } from "./board.ts";

const START_COMMAND = /^start board (beginner|intermediate)$/;
const START_HINT =
  'Say "start board beginner" or "start board intermediate" with one play-style data part.';

export interface MinesweeperGameOptions {
  /** The player for one board, built from the play style that started it. */
  createSeat: (style: PlayStyle) => MatchSeat;
}

function resultLine(difficulty: Difficulty, result: MatchResult): string {
  const seconds = Math.round(result.durationMs / 1000);
  const guesses = `${result.guesses} ${result.guesses === 1 ? "guess" : "guesses"}`;
  return result.outcome === "won"
    ? `Won the ${difficulty} board in ${seconds} s with ${guesses}`
    : `Hit a mine on the ${difficulty} board after ${seconds} s and ${guesses}`;
}

export function createMinesweeperGame(
  options: MinesweeperGameOptions,
): GameModule {
  return {
    name: "Minesweeper",
    noun: "Board",
    hint: START_HINT,
    skill: {
      id: "play-board",
      name: "Play a board",
      description: `Plays one Minesweeper board to a win or a loss. ${START_HINT}`,
      tags: ["game"],
    },
    command(text, data) {
      const command = START_COMMAND.exec(text);
      if (!command) return null;
      if (data.length !== 1) {
        return {
          reject: `"start board" needs exactly one play-style data part. ${START_HINT}`,
        };
      }
      const parsed = parsePlayStyle(data[0]);
      if (!parsed.success) {
        return {
          reject: `"start board" has a malformed play-style data part: ${parsed.reason}`,
        };
      }
      const difficulty = command[1] as Difficulty;
      const style = parsed.style;
      return {
        started: `Board started: ${difficulty}`,
        begin: (context) =>
          createMatch({
            difficulty,
            seed: context.seed,
            style,
            seat: options.createSeat(style),
            outbox: context.outbox,
            now: context.now,
            onProgress: context.onProgress,
            onEnd: (result) =>
              context.onEnd({
                status: result.outcome === "won" ? "Board won" : "Board lost",
                artifact: {
                  name: "board-result",
                  text: resultLine(difficulty, result),
                  data: {
                    outcome: result.outcome,
                    durationMs: result.durationMs,
                    guesses: result.guesses,
                    llmCalls: result.llmCalls,
                    playerTokens: result.playerTokens,
                  },
                },
              }),
          }),
      };
    },
  };
}
