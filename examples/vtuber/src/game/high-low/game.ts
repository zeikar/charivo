// High-Low as a game module: one deck per task, started by "start high-low"
// or "start high-low round <n>" (n from 1 to 99) with one High-Low style data
// part. The round is only told in the deck's opening line.
import type { GameModule } from "../brain.ts";
import { createHighLowMatch } from "./match.ts";
import type { HighLowResult, HighLowSeat } from "./match.ts";
import { parseHighLowStyle } from "./style.ts";
import type { HighLowStyle } from "./style.ts";

const START_COMMAND = /^start high-low(?: round ([1-9]\d?))?$/;
const START_HINT =
  'Say "start high-low", or "start high-low round <n>" for a later round (n from 1 to 99), with one High-Low style data part.';

export interface HighLowGameOptions {
  /** The player for one deck, built from the style that started it. */
  createSeat: (style: HighLowStyle) => HighLowSeat;
}

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

function resultLine(result: HighLowResult): string {
  const seconds = Math.round(result.durationMs / 1000);
  return `Banked ${count(result.banked, "point", "points")} over ${count(result.runs, "run", "runs")} in ${seconds} s, with ${count(result.cashOuts, "cash-out", "cash-outs")} and ${count(result.busts, "bust", "busts")}`;
}

export function createHighLowGame(options: HighLowGameOptions): GameModule {
  return {
    name: "High-Low",
    noun: "Deck",
    hint: START_HINT,
    skill: {
      id: "play-high-low",
      name: "Play a High-Low deck",
      description: `Plays one 52-card High-Low deck for a fixed number of calls, calling higher or lower and cashing out runs. ${START_HINT}`,
      tags: ["game"],
    },
    command(text, data) {
      const matched = START_COMMAND.exec(text);
      if (!matched) return null;
      const round = matched[1] === undefined ? 1 : Number(matched[1]);
      if (data.length !== 1) {
        return {
          reject: `"start high-low" needs exactly one High-Low style data part. ${START_HINT}`,
        };
      }
      const parsed = parseHighLowStyle(data[0]);
      if (!parsed.success) {
        return {
          reject: `"start high-low" has a malformed High-Low style data part: ${parsed.reason}`,
        };
      }
      const style = parsed.style;
      return {
        started: "Deck started",
        begin: (context) =>
          createHighLowMatch({
            seed: context.seed,
            round,
            style,
            seat: options.createSeat(style),
            outbox: context.outbox,
            now: context.now,
            onProgress: context.onProgress,
            onEnd: (result) =>
              context.onEnd({
                status: "Deck over",
                artifact: {
                  name: "high-low-result",
                  text: resultLine(result),
                  data: {
                    banked: result.banked,
                    runs: result.runs,
                    busts: result.busts,
                    cashOuts: result.cashOuts,
                    durationMs: result.durationMs,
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
