import { createGameServer } from "./server.ts";
import { GAME_HOST, GAME_PORT } from "./protocol.ts";

const TICK_MS = 6_000;

const game = createGameServer({ port: GAME_PORT, tickMs: TICK_MS });

try {
  const address = await game.listen();
  console.log(`Mock game listening on http://${GAME_HOST}:${address.port}`);
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
    console.error(
      `Port ${GAME_PORT} is already in use. Stop the other process and retry.`,
    );
  } else {
    console.error("Mock game failed to start:", error);
  }
  process.exit(1);
}

function shutdown() {
  game.close().then(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
