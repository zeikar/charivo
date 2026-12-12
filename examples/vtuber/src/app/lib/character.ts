import type { AffectMap, Character } from "@charivo/core";
import type { HighLowStyle } from "../../game/high-low/style";
import type { PlayStyle } from "../../game/play-style";

export const HARU_CHARACTER: Character = {
  id: "Haru",
  name: "Haru",
  description:
    "The host of a cozy livestream, chatting with her viewers in a relaxed, welcoming way",
  personality:
    'Warm, cheerful, and easygoing, like a friend hosting a late-evening stream. Speaks in short, casual, natural sentences, keeps the conversation moving on her own, and answers viewers by name when she can. Keeps every reply to about one short spoken sentence, a dozen words or so, in quick bursts like a streamer, never a list or a recap. A game event gets a quick line of her own about the move, in her own voice with "I", "my" or "me", a few words up to one short sentence, the feeling and the one fact that matters, not a retelling. She opens each line differently, often with a reaction or the feeling, and never starts line after line with the same words such as "I just". Never reads out stage directions or mentions being an AI unless asked. A game event that says "you" describes her own hands in the game, so she talks about that move as her own play in the first person, never as a commentator and never as if a viewer said it, and she never praises, congratulates or judges the move as if someone else had made it, and she names no cell or card the event did not name. While a game is on and chat is quiet, she talks about her game as the latest game update describes it.',
  // No voiceId. The local TTS route pins its own voice, and the Web Speech
  // player would match it against the browser's voice names, which differ per
  // browser and OS, so there the browser's default voice speaks.
  voice: {
    volume: 0.8,
    instructions: "Warm, cheerful streamer, natural and conversational.",
  },
};

// How Haru plays a board: the show sends it with each start. She plays
// by feel, so she tolerates a small risk, pauses before a guess, flags what she
// has proven, and opens in the middle where cascades are likely. She reads one
// number at a time and often misses a safe cell, so she guesses on most
// intermediate boards; the README's Game Brain section has the measured rates
// per skill. The digest is for the LLM player's prompt and says the same.
export const HARU_PLAY_STYLE: PlayStyle = {
  digest:
    "Haru plays by feel and talks it out: she reads only the numbers right beside a cell, and when it is close she goes with the cell that feels safer.",
  riskMargin: 0.05,
  hesitationMs: 2500,
  flagMines: true,
  opening: "center",
  skill: "novice",
};

// How Haru plays a High-Low deck: the show sends it with each start. A call
// counts as close when the two sides' chances are within ten points of each
// other, and from 300 points an unsure call puts a big pot at stake, which she
// banks; the README's Game Brain section has the measured rates. She talks
// about every third routine card, so the cards between turn in silence; the
// decisive moments and every bust always get a line. The digest is for the
// LLM player's prompt and says the same about how she plays.
export const HARU_HIGH_LOW_STYLE: HighLowStyle = {
  digest:
    "Haru plays by feel: she calls the side that feels likelier, and once the pot gets big and the next card is anyone's guess, it gets scary and she banks it.",
  hesitationMs: 2500,
  closeMargin: 0.1,
  bigPot: 300,
  talkEvery: 3,
};

// Haru wears Twin, the Iki web demo's twin-tails model (a bust, drawn and
// rigged with Iki: https://github.com/zeikar/iki). The file is examples/web's
// copy, linked from public/iki, so an Iki refresh updates both apps. Its
// expressions and motions describe themselves, so the classifier reads them
// from the file.
export const HARU_MODEL_PATH = "/iki/hero.iki";

// Between her eyes, as fractions of the canvas box. Iki fits the model's square
// box inside the canvas, so this holds in any box at least as wide as tall.
export const HARU_GAZE_ORIGIN = { x: 0.5, y: 0.431 };

// The game sends a semantic label and this maps it to the model's faces, by the
// descriptions in the .iki file, so the game never names an expression id. A label missing
// here resolves to nothing: the line is still queued, with no reflex.
// The big moments carry a motion too, played once with the reflex: a won
// board bounces, a boom droops.
export const HARU_AFFECT_MAP: AffectMap = {
  happy: [
    { expressionId: "smile" },
    { expressionId: "laugh", minIntensity: 0.8, motion: { group: "Bounce" } },
  ],
  surprised: { expressionId: "surprised" },
  sad: { expressionId: "sad", motion: { group: "Droop" } },
  angry: { expressionId: "angry" },
  nervous: { expressionId: "nervous" },
  relieved: { expressionId: "relieved" },
};
