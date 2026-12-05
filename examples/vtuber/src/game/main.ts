import { createLlmPlayer } from "./llm-player.ts";
import type { LlmProcessBudget } from "./llm-player.ts";
import type { MatchSeat } from "./match.ts";
import { createMinesweeperGame } from "./minesweeper/game.ts";
import type { PlayStyle } from "./play-style.ts";
import {
  createHybridPlayer,
  createRulePlayer,
  defaultShouldUseLlm,
} from "./player.ts";
import { createGameServer } from "./server.ts";
import { GAME_HOST, GAME_PORT } from "./protocol.ts";

// The only place the game reads the key. It is never logged.
const apiKey = process.env.OPENAI_API_KEY;
// Shared by every board's LLM player, so the per-process cap holds.
const processBudget: LlmProcessBudget = { calls: 0 };

function createSeat(style: PlayStyle): MatchSeat {
  const rule = createRulePlayer(style);
  if (!apiKey) {
    return { player: rule, usage: () => ({ llmCalls: 0, tokens: 0 }) };
  }
  const llm = createLlmPlayer({ apiKey, fetch, rule, style, processBudget });
  return {
    player: createHybridPlayer({
      rule,
      llm,
      shouldUseLlm: defaultShouldUseLlm(style),
    }),
    usage: () => llm.usage(),
  };
}

const game = createGameServer({
  port: GAME_PORT,
  games: [createMinesweeperGame({ createSeat })],
});

try {
  const address = await game.listen();
  console.log(
    apiKey
      ? "Player: hybrid (solver, OpenAI on forced guesses)"
      : "Player: rule only (no OPENAI_API_KEY)",
  );
  console.log(`Game listening on http://${GAME_HOST}:${address.port}`);
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
    console.error(
      `Port ${GAME_PORT} is already in use. Stop the other process and retry.`,
    );
  } else {
    console.error("Game failed to start:", error);
  }
  process.exit(1);
}

function shutdown() {
  game.close().then(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
