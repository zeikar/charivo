// The High-Low LLM player: asks the model on decisive turns only, through
// `llm-choice.ts`. The reply is the choice alone, and no model text leaves
// this player: a decision's reason is the fixed clause for the turn's kind,
// the same whoever decided. Every failure falls back to the rule pick.

import { createLlmChooser } from "../llm-choice.ts";
import type { LlmPlayerUsage, LlmProcessBudget } from "../llm-choice.ts";
import type { DecideOptions, PlayerDecision } from "../player.ts";
import type { HighLowAction, HighLowView } from "./deck.ts";
import { decisive, legalActions, TURN_REASON } from "./player.ts";
import type { HighLowPlayer } from "./player.ts";
import type { HighLowStyle } from "./style.ts";

// Static and persona-neutral, so every call shares one prompt prefix; the
// persona arrives as the style's digest in the user message.
export const HIGH_LOW_LLM_SYSTEM_PROMPT =
  "You make one High-Low decision. A card lies face-up and the next card " +
  "comes from what is left of one deck; aces are high and suits never " +
  "matter. A right call raises the run's points, a wrong call loses the run, " +
  "and a card of the same rank changes nothing. This turn is either a close " +
  "call or a big pot at stake. Each option comes with its exact chance and " +
  "what it pays, so choose by the play style given and a hunch. Reply with " +
  "JSON. `choice` is the option's number.";

// A static schema, as Minesweeper's: higher, lower and a cash-out are at most
// three options, and the reply has nothing for narration to read.
export const HIGH_LOW_LLM_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "high_low_choice",
    strict: true,
    schema: {
      type: "object",
      properties: {
        choice: { type: "integer", minimum: 1, maximum: 3 },
      },
      required: ["choice"],
      additionalProperties: false,
    },
  },
};

const RANK_WORDS: Record<string, string> = {
  "2": "a two",
  "3": "a three",
  "4": "a four",
  "5": "a five",
  "6": "a six",
  "7": "a seven",
  "8": "an eight",
  "9": "a nine",
  T: "a ten",
  J: "a jack",
  Q: "a queen",
  K: "a king",
  A: "an ace",
};

function callOption(
  name: string,
  side: number,
  left: number,
  pays: number,
): string {
  const percent = Math.round((side / left) * 100);
  return (
    `${name}: wins on ${side} of ${left} cards (${percent}%), ` +
    `the run then stands at ${pays} points.`
  );
}

function optionLine(view: HighLowView, action: HighLowAction): string {
  switch (action) {
    case "higher":
      return callOption("Higher", view.higher, view.left, view.ifHigher);
    case "lower":
      return callOption("Lower", view.lower, view.left, view.ifLower);
    case "cash-out":
      return (
        `Cash out: banks the run's ${view.rungs[view.rungs.length - 1]} ` +
        "points for sure and starts a new run on this card."
      );
  }
}

export function highLowUserMessage(
  view: HighLowView,
  options: HighLowAction[],
  style: HighLowStyle,
): string {
  const { rungs } = view;
  const same = view.left - view.higher - view.lower;
  const run =
    rungs.length === 0
      ? "This run has no right call yet."
      : `This run has ${rungs.length} right ` +
        `${rungs.length === 1 ? "call" : "calls"} and stands at ` +
        `${rungs[rungs.length - 1]} points.`;
  return [
    `Run ${view.run}. Face-up card: ${RANK_WORDS[view.card[0]]}. ` +
      `${view.left} cards left: ${view.higher} higher, ${view.lower} lower, ` +
      `${same} the same rank.`,
    `${run} Banked this deck: ${view.banked} points.`,
    "Options:",
    ...options.map((action, i) => `${i + 1}. ${optionLine(view, action)}`),
    `Play style: ${style.digest}`,
  ].join("\n");
}

export interface HighLowLlmPlayer extends HighLowPlayer {
  usage(): LlmPlayerUsage;
}

export interface HighLowLlmPlayerOptions {
  apiKey: string;
  fetch: typeof fetch;
  /** The fallback, and the decider on every routine turn. */
  rule: HighLowPlayer;
  style: HighLowStyle;
  processBudget: LlmProcessBudget;
}

export function createHighLowLlmPlayer(
  options: HighLowLlmPlayerOptions,
): HighLowLlmPlayer {
  const { rule, style } = options;
  const chooser = createLlmChooser({
    apiKey: options.apiKey,
    fetch: options.fetch,
    processBudget: options.processBudget,
    noun: "deck",
  });

  // `why` is always a fixed string from `llm-choice.ts`, never provider text.
  async function fallback(
    view: HighLowView,
    decideOptions: DecideOptions,
    why: string,
  ): Promise<PlayerDecision<HighLowAction>> {
    console.warn(`LLM player fell back to the rule pick: ${why}`);
    const decision = await rule.decide(view, decideOptions);
    return { ...decision, by: "fallback" };
  }

  return {
    usage: () => chooser.usage(),

    async decide(view, decideOptions) {
      const kind = decisive(view, style);
      if (kind === null) return rule.decide(view, decideOptions);
      const actions = legalActions(view);
      const result = await chooser.choose({
        systemPrompt: HIGH_LOW_LLM_SYSTEM_PROMPT,
        responseFormat: HIGH_LOW_LLM_RESPONSE_FORMAT,
        userMessage: highLowUserMessage(view, actions, style),
        optionCount: actions.length,
        signal: decideOptions.signal,
      });
      if ("failed" in result) {
        return fallback(view, decideOptions, result.failed);
      }
      return {
        action: actions[result.reply.choice - 1],
        reason: TURN_REASON[kind],
        by: "llm",
      };
    },
  };
}
