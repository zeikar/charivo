// The Minesweeper LLM player: asks the model to pick among near-tied forced
// guesses, through `llm-choice.ts`, which holds the key and the network call.
// Every failure falls back to the rule pick, and the model's reason is
// capped and filtered before it can be narrated.

import { createLlmChooser } from "./llm-choice.ts";
import type { LlmPlayerUsage, LlmProcessBudget } from "./llm-choice.ts";
import { cellLabel } from "./minesweeper/board.ts";
import type { BoardAction, BoardObservation } from "./minesweeper/board.ts";
import type { PlayStyle } from "./play-style.ts";
import { certainMove, guessCandidates } from "./player.ts";
import type {
  DecideOptions,
  GuessCandidate,
  MinesweeperPlayer,
  Observation,
  PlayerDecision,
} from "./player.ts";

export {
  LLM_PLAYER_MODEL,
  LLM_PLAYER_TIMEOUT_MS,
  LLM_PLAYER_MAX_COMPLETION_TOKENS,
  MAX_LLM_CALLS_PER_TASK as MAX_LLM_CALLS_PER_BOARD,
  MAX_LLM_CALLS_PER_PROCESS,
} from "./llm-choice.ts";
export type { LlmPlayerUsage, LlmProcessBudget } from "./llm-choice.ts";

export const LLM_REASON_MAX_CODE_POINTS = 60;
/** Replaces a reason that names a number, a cell or odds, which the narration could contradict. */
export const LLM_NEUTRAL_REASON = "a near tie, settled on a hunch";
// Every cell label carries a digit, so this catches labels and numbers alike.
const NAMES_A_NUMBER_OR_CELL = /\p{Nd}/u;
// Whole words only. Broad on purpose: a harmless "half" lost to the neutral
// reason costs less than odds the board does not back.
const NAMES_ODDS =
  /[%\uFF05]|(?<![\p{L}\p{N}])(?:(?:coin|toss)[\s\p{Pd}]*(?:flip|toss|up)(?:s|es)?|chances?|odds|per\s?cent(?:ages?)?|fifty|one[\s\p{Pd}]+(?:in|out[\s\p{Pd}]of)|(?:un)?likely|likelier|likeliest|likelihood|probabl[ey]|probabilit(?:y|ies)|half)(?![\p{L}\p{N}])/iu;

// Static and persona-neutral, so every call shares one prompt prefix; the
// persona arrives as the play style's digest in the user message.
export const LLM_PLAYER_SYSTEM_PROMPT =
  "You choose one Minesweeper move. You see no cell that is certainly safe, " +
  "so this is a guess. Each candidate comes with its mine chance, and the " +
  "candidates look close to equally risky, so choose by the play style given, " +
  "a hunch, a pattern, or a preference for cells that could open an area. " +
  "Reply with JSON. `choice` is the candidate's number. `reason` is one short " +
  "clause with no subject, at most 10 words, with no numbers, percentages, " +
  "odds or cell names.";

// A static schema: a per-call enum of cells would be a new strict schema each
// time, and each new schema pays a first-request processing delay. `maxLength`
// is unsupported in strict mode, so the reason is capped in code.
export const LLM_PLAYER_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "minesweeper_guess",
    strict: true,
    schema: {
      type: "object",
      properties: {
        choice: { type: "integer", minimum: 1, maximum: 4 },
        reason: { type: "string" },
      },
      required: ["choice", "reason"],
      additionalProperties: false,
    },
  },
};

export interface LlmPlayer extends MinesweeperPlayer {
  usage(): LlmPlayerUsage;
}

export interface LlmPlayerOptions {
  apiKey: string;
  fetch: typeof fetch;
  /** The fallback, and the decider whenever the turn is not a real choice. */
  rule: MinesweeperPlayer;
  style: PlayStyle;
  processBudget: LlmProcessBudget;
}

function riskWords(risk: number): string {
  if (risk < 0.1) return "small";
  if (risk < 0.3) return "moderate";
  if (risk < 0.45) return "high";
  if (risk <= 0.55) return "coin flip";
  return "likely a mine";
}

function localFacts(view: BoardObservation, c: GuessCandidate): string[] {
  const facts: string[] = [];
  const colEdge = c.col === 0 || c.col === view.cols - 1;
  const rowEdge = c.row === 0 || c.row === view.rows - 1;
  if (colEdge && rowEdge) facts.push("corner");
  else if (colEdge || rowEdge) facts.push("edge");
  const numbers: string[] = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const col = c.col + dc;
      const row = c.row + dr;
      if ((dr === 0 && dc === 0) || col < 0 || row < 0) continue;
      if (col >= view.cols || row >= view.rows) continue;
      const cell = view.cells[row * view.cols + col];
      if (cell.state === "open" && cell.number > 0) {
        numbers.push(`the ${cell.number} at ${cellLabel(col, row)}`);
      }
    }
  }
  facts.push(
    numbers.length === 0
      ? "next to no number"
      : `touches ${numbers.slice(0, 3).join(", ")}`,
  );
  return facts;
}

export function llmPlayerUserMessage(
  view: BoardObservation,
  exact: boolean,
  candidates: GuessCandidate[],
  style: PlayStyle,
): string {
  const flagged = view.cells.filter((c) => c.state === "flagged").length;
  const hidden = view.cells.filter((c) => c.state === "hidden").length;
  const lines = [
    `Board ${view.cols}x${view.rows}, ${view.mines} mines, ` +
      `${view.mines - flagged} not flagged, ${hidden} hidden cells.`,
    exact ? "Mine chances are exact." : "Mine chances are estimates.",
    "Candidates:",
    ...candidates.map((c, i) => {
      const percent = Math.round(c.risk * 100);
      return (
        `${i + 1}. ${cellLabel(c.col, c.row)}: ${percent}% mine chance ` +
        `(${riskWords(c.risk)}), ${localFacts(view, c).join(", ")}`
      );
    }),
    `Play style: ${style.digest}`,
  ];
  return lines.join("\n");
}

/**
 * Turns control and format characters into a space when they are whitespace
 * and drops them otherwise, collapses whitespace, and caps at
 * `LLM_REASON_MAX_CODE_POINTS` code points.
 */
export function capReason(reason: string): string {
  const flat = reason
    .replace(/[\p{Cc}\p{Cf}]/gu, (ch) => (/\s/.test(ch) ? " " : ""))
    .replace(/\s+/g, " ")
    .trim();
  return [...flat].slice(0, LLM_REASON_MAX_CODE_POINTS).join("").trimEnd();
}

export function createLlmPlayer(options: LlmPlayerOptions): LlmPlayer {
  const { rule, style } = options;
  const chooser = createLlmChooser({
    apiKey: options.apiKey,
    fetch: options.fetch,
    processBudget: options.processBudget,
    noun: "board",
  });

  // `why` is always a fixed string from this file or `llm-choice.ts`, never
  // provider text.
  async function fallback(
    obs: Observation<BoardObservation>,
    decideOptions: DecideOptions,
    why: string,
  ): Promise<PlayerDecision<BoardAction>> {
    console.warn(`LLM player fell back to the rule pick: ${why}`);
    const decision = await rule.decide(obs, decideOptions);
    return { ...decision, by: "fallback" };
  }

  return {
    usage: () => chooser.usage(),

    async decide(obs, decideOptions) {
      const { view, analysis } = obs;
      const candidates = guessCandidates(analysis, view, style.riskMargin);
      if (
        certainMove(analysis, view, style) !== null ||
        candidates.length < 2
      ) {
        return rule.decide(obs, decideOptions);
      }
      const result = await chooser.choose({
        systemPrompt: LLM_PLAYER_SYSTEM_PROMPT,
        responseFormat: LLM_PLAYER_RESPONSE_FORMAT,
        userMessage: llmPlayerUserMessage(
          view,
          analysis.exact,
          candidates,
          style,
        ),
        optionCount: candidates.length,
        signal: decideOptions.signal,
      });
      if ("failed" in result) {
        return fallback(obs, decideOptions, result.failed);
      }
      const { choice, reason } = result.reply;
      const capped = typeof reason === "string" ? capReason(reason) : "";
      if (capped === "") return fallback(obs, decideOptions, "empty reason");
      const picked = candidates[choice - 1];
      return {
        action: { type: "reveal", col: picked.col, row: picked.row },
        reason:
          NAMES_A_NUMBER_OR_CELL.test(capped) || NAMES_ODDS.test(capped)
            ? LLM_NEUTRAL_REASON
            : capped,
        by: "llm",
      };
    },
  };
}
