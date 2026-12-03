// Live check, off by default: sends second-person game events through the real
// prompt path (Charivo, LLM manager, cascade brain, the /api/chat route) and
// logs what Haru says, to be read for first-person narration. It asserts only
// that a reply exists; the reading is the test. Every case is one paid call.
//
//   env -u OPENAI_API_KEY RUN_VTUBER_LIVE=1 VTUBER_LLM_PROVIDER=openai \
//     OPENAI_LOG=off node --env-file=examples/vtuber/.env.local \
//     node_modules/vitest/vitest.mjs run \
//     examples/vtuber/src/app/lib/narration.live.test.ts
import { NextRequest } from "next/server";
import { createCharivo, type LLMClient, type TTSManager } from "@charivo/core";
import { createCascadeBrain, createLLMManager } from "@charivo/llm";
import { describe, expect, it } from "vitest";
import { createCharivoCascadePort } from "../../adapters/charivo-cascade-port";
import { agentEventInput, directorCueInput } from "../../director/line-input";
import { SHOW_MAX_HISTORY_TURNS } from "../api/demo-limits";
import { POST } from "../api/chat/route";
import { HARU_CHARACTER } from "./character";
import { createEmotionMemory } from "./emotion";
import { createReplyReview } from "./reply-review";

const live =
  process.env.RUN_VTUBER_LIVE === "1" && !!process.env.OPENAI_API_KEY;

const fakeTTS = {
  speak: async () => {},
  stop: async () => {},
  setVoice() {},
  isSupported: () => true,
} as unknown as TTSManager;

// Posts to the real route handler, so the provider switch, the model and the
// reply bound are the ones the show uses.
const routeClient: LLMClient = {
  async call(messages) {
    const response = await POST(
      new NextRequest("http://127.0.0.1:3002/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages }),
      }),
    );
    if (!response.ok) throw new Error(`chat route answered ${response.status}`);
    const body = (await response.json()) as { message: string };
    return body.message;
  },
};

function setup() {
  const emotions = createEmotionMemory();
  const brain = createCascadeBrain(
    createLLMManager(emotions.tagging(routeClient), {
      maxHistoryTurns: SHOW_MAX_HISTORY_TURNS,
      directionRole: "user",
    }),
    { review: createReplyReview(emotions) },
  );
  createCharivo({ brain, tts: fakeTTS, character: HARU_CHARACTER });
  return { brain, port: createCharivoCascadePort(brain) };
}

const EVENTS: Record<string, string> = {
  guess: "You saw no safe cell and took D4 over E4 on a coin flip: safe.",
  cascade:
    "Your click on C3 opened a big empty area and cleared a large part of the board at once.",
  boom: "That board is over: you clicked F6 and it was a mine. The board is lost.",
  win: "That board is over: you revealed the last safe cell and cleared the whole board. You won.",
};

describe.skipIf(!live)("Haru narrates game events in the first person", () => {
  for (const [name, text] of Object.entries(EVENTS)) {
    it(`event: ${name}`, async () => {
      const { port } = setup();
      const result = await port.speak(agentEventInput("game", text));
      console.log(`[narration:${name}] ${result.text}`);
      expect(result.text.length).toBeGreaterThan(0);
    }, 60_000);
  }

  it("idle cue after a silent board state", async () => {
    const { brain, port } = setup();
    const silent = brain.submit({
      kind: "event",
      source: "game",
      text: "You are playing Minesweeper on a beginner board. 12 cells are open, 2 flags are placed, and nothing is lost yet.",
      respond: "silent",
      history: { replaceKey: "game:state" },
    });
    await silent.done;
    const result = await port.speak(
      directorCueInput(
        'Chat is quiet. Keep the current topic, "Playing Minesweeper", going with one short new thought.',
      ),
    );
    console.log(`[narration:idle] ${result.text}`);
    expect(result.text.length).toBeGreaterThan(0);
  }, 60_000);
});
