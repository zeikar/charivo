// Live check, off by default: sends second-person game events through the real
// prompt path (Charivo, LLM manager, cascade brain, the /api/chat route) and
// logs what Haru says, to be read for first-person narration; the reading is
// the test. Every case is one paid call. Most cases assert only that a reply
// exists. The asserted cases also check the shape of the reply, and since
// replies vary they replay three times: the strict check must hold for every
// reply, the wanted shape for at least two of three. They are three paid calls
// each.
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
import {
  agentEventInput,
  directorCueInput,
  viewerChatInput,
} from "../../director/line-input";
import type { LineInput } from "../../director/types";
import { HIGH_LOW_SEGMENT } from "./show-plan";
import { SHOW_MAX_HISTORY_TURNS } from "../api/demo-limits";
import { POST } from "../api/chat/route";
import { HARU_CHARACTER } from "./character";
import { GAMES } from "./games";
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
  const brain = createCascadeBrain(
    createLLMManager(routeClient, {
      maxHistoryTurns: SHOW_MAX_HISTORY_TURNS,
      directionRole: "user",
    }),
    { review: createReplyReview(async () => ({})) },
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

type AssertedCase = {
  name: string;
  // Events she answers and keeps, sent first, in the show's order.
  answered?: LineInput[];
  // Then sent as silent events, in the show's order, then the event to answer.
  silent: string[];
  input: LineInput;
  // Every reply must pass it.
  strict: (reply: string) => boolean;
  // At least WANTED_OF_RUNS replies must have this shape.
  wanted: (reply: string) => boolean;
};

const RUNS = 3;
const WANTED_OF_RUNS = 2;

// Each run is a fresh setup, so no history carries from one reply to the next.
async function runAsserted(c: AssertedCase) {
  const replies: string[] = [];
  for (let i = 0; i < RUNS; i += 1) {
    const { brain, port } = setup();
    for (const input of c.answered ?? []) await port.speak(input);
    for (const text of c.silent) {
      await brain.submit({
        kind: "event",
        source: "game",
        text,
        respond: "silent",
        history: { replaceKey: "game:state" },
      }).done;
    }
    const result = await port.speak(c.input);
    console.log(`[narration:${c.name}#${i + 1}] ${result.text}`);
    replies.push(result.text);
  }
  expect(replies.filter((r) => !c.strict(r))).toEqual([]);
  // The replies ride in the object so a failure shows what was said.
  expect({
    replies,
    wanted: replies.filter(c.wanted).length >= WANTED_OF_RUNS,
  }).toMatchObject({ wanted: true });
}

const VERDICT =
  /\b(smart|wise|clever|well played|well done|(good|nice|great) (call|move|play|job|choice|idea|one))\b/i;
const YOU_BEFORE_MOVE =
  /\byou(r)?\s+(\w+\s+)?(cashed|banked|called|call|streak|pot)\b/i;
const FIRST_PERSON = /\b(I|I'm|I've|my|me)\b/i;

const cashOutStrict = (reply: string) =>
  !VERDICT.test(reply) && !YOU_BEFORE_MOVE.test(reply);
const cashOutWanted = (reply: string) => FIRST_PERSON.test(reply);

// Not live: pins the shape checks so an edit cannot quietly loosen them.
describe("cash-out shape checks", () => {
  it.each([
    "Smart to cash out that streak of six!",
    "I think it was smart to cash out",
    "You cashed out!",
  ])("strict rejects %j", (reply) => {
    expect(cashOutStrict(reply)).toBe(false);
  });

  it.each([
    "I cashed out my streak of six, phew!",
    "One more call and I'd have lost it all",
  ])("accepts %j as strict and wanted", (reply) => {
    expect(cashOutStrict(reply)).toBe(true);
    expect(cashOutWanted(reply)).toBe(true);
  });
});

const CARD_NAMED = /\b(nine|clubs?)\b/i;
const HIGH_LOW_NAMED = /high[\s-]?low/i;
const START_WORD = /\b(play|playing|start|starting|begin|let['’]s|time for)\b/i;

const announceStrict = (reply: string) => !CARD_NAMED.test(reply);
const announceWanted = (reply: string) =>
  HIGH_LOW_NAMED.test(reply) && START_WORD.test(reply);

describe("announcement shape checks", () => {
  it("strict rejects a reply that names the face-up card", () => {
    expect(
      announceStrict("High-Low time, starting on the nine of clubs!"),
    ).toBe(false);
  });

  it("accepts a reply that announces the game without a card", () => {
    const reply = "Time for High-Low, I'm about to play it, higher or lower!";
    expect(announceStrict(reply)).toBe(true);
    expect(announceWanted(reply)).toBe(true);
  });

  it("strict lets a common word that is also a rank through", () => {
    expect(announceStrict("Give me ten seconds, then we play High-Low!")).toBe(
      true,
    );
  });

  it("wanted accepts the game name in any casing and a curly apostrophe", () => {
    expect(announceWanted("High Low, here we go, I'll play!")).toBe(true);
    expect(announceWanted("high-low time, begin!")).toBe(true);
    expect(announceWanted("Let’s do High-Low!")).toBe(true);
  });

  it("wanted rejects a reply with no game name", () => {
    expect(announceWanted("Let's start a card game!")).toBe(false);
  });
});

const ANOTHER_ROUND_WORD =
  /\b(one more|another|again|round|next|keep going)\b/i;

// The strict check is the cash-out's: no verdict, and no "you" before her move.
const laterRoundStrict = cashOutStrict;
const laterRoundWanted = (reply: string) => ANOTHER_ROUND_WORD.test(reply);

describe("later-round shape checks", () => {
  it("wanted accepts a reply that goes on to another round", () => {
    expect(laterRoundWanted("Time for one more round, here we go!")).toBe(true);
  });

  it("wanted rejects a reply that starts as if it were the first deck", () => {
    expect(laterRoundWanted("Let's play High-Low, a fresh deck!")).toBe(false);
  });
});

// Mirrors deckStateText's first view of a deck.
const ANNOUNCE_STATE =
  "You are on run 1 with 51 calls left: the nine of clubs is face up, nothing won on this run yet, and 0 points banked.";

const CASH_OUT_STATE =
  "You are on run 2 with 6 calls left: the king of spades is face up, nothing won on this run yet, and 450 points banked.";
const CASH_OUT_EVENT =
  "You cashed out a streak of 3 on the queen of hearts and banked 150 points, for a total of 450 points.";

// Mirrors rankTurn's deck end line and deckStartLine's round 2.
const LATER_ROUND_END_EVENT =
  "That deck is over: your last call, higher, turned up the five of hearts: right, so your streak of 3 banks 150 points as it stands. You banked 450 in all.";
const LATER_ROUND_EVENT =
  "You still have time for one more round of High-Low, so you started round 2.";

// Mirrors deckStateText's over view, after the deck LATER_ROUND_END_EVENT ends.
const OVER_STATE = "Your deck is over: you banked 450 points.";
// Mirrors the Director's idle cue in a topic segment.
const HIGH_LOW_IDLE_CUE = `Chat is quiet. Keep the current topic, "${HIGH_LOW_SEGMENT.title}", going with one short new thought.`;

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

  it("a cash-out is her own move", async () => {
    await runAsserted({
      name: "cash-out",
      silent: [CASH_OUT_STATE],
      input: agentEventInput("game", CASH_OUT_EVENT),
      strict: cashOutStrict,
      wanted: cashOutWanted,
    });
  }, 180_000);

  it("a later round is one more", async () => {
    await runAsserted({
      name: "later-round",
      answered: [agentEventInput("game", LATER_ROUND_END_EVENT)],
      silent: [ANNOUNCE_STATE],
      input: agentEventInput("game", LATER_ROUND_EVENT),
      strict: laterRoundStrict,
      wanted: laterRoundWanted,
    });
  }, 180_000);

  it("the segment's cue announces the game", async () => {
    await runAsserted({
      name: "announce",
      silent: [ANNOUNCE_STATE],
      input: directorCueInput(HIGH_LOW_SEGMENT.cue),
      strict: announceStrict,
      wanted: announceWanted,
    });
  }, 180_000);

  const LOGGED: Record<string, string> = {
    "bust loses a right call":
      "You called lower on the seven of clubs and the king of spades came up: bust, losing 100 points, and your banked total stays 200 points.",
    "decisive call announced":
      "You let your big pot of 400 points ride and call higher on the nine of diamonds.",
  };
  for (const [name, text] of Object.entries(LOGGED)) {
    it(`event: ${name}`, async () => {
      const { port } = setup();
      const result = await port.speak(agentEventInput("game", text));
      console.log(`[narration:${name}] ${result.text}`);
      expect(result.text.length).toBeGreaterThan(0);
    }, 60_000);
  }

  // No phrase check: "no next round tonight" is right and a goodbye is wrong,
  // and no word list tells those apart, so the read judges it.
  it("play is done", async () => {
    const restNote = GAMES["high-low"].restNote;
    if (restNote === null) throw new Error("High-Low has no rest note");
    for (let i = 0; i < RUNS; i += 1) {
      const { brain, port } = setup();
      // The show's order: the deck's last state, the app's note right behind
      // it, then the end line she answers.
      for (const text of [OVER_STATE, restNote]) {
        await brain.submit({
          kind: "event",
          source: "game",
          text,
          respond: "silent",
          history: { replaceKey: "game:state" },
        }).done;
      }
      const inputs: [string, LineInput][] = [
        ["end", agentEventInput("game", LATER_ROUND_END_EVENT)],
        ["idle", directorCueInput(HIGH_LOW_IDLE_CUE)],
        [
          "viewer",
          viewerChatInput("mika", "One more round please! Play another deck?"),
        ],
      ];
      for (const [step, input] of inputs) {
        const result = await port.speak(input);
        console.log(`[narration:play-done:${step}#${i + 1}] ${result.text}`);
        expect(result.text.length).toBeGreaterThan(0);
      }
    }
  }, 300_000);
});
