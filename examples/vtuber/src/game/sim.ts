// A fixed fake game: each level is a script of 8 beats with no randomness.
// It knows nothing about faces: a notification carries only a semantic hint.
import type { GameUrgency } from "./protocol.ts";

export interface GameNotificationDraft {
  urgency: GameUrgency;
  ttlMs: number;
  text: string;
  affectHint?: string;
  /** `false` asks for the face only; the show says nothing. */
  speak?: false;
}

export interface GameBeat {
  stateText: string;
  notification?: GameNotificationDraft;
  progress: {
    /** Zero-based. */
    index: number;
    total: number;
    finished: boolean;
    summary: string;
  };
}

export interface GameSim {
  start(level: number): void;
  step(): GameBeat;
  stop(): void;
  isRunning(): boolean;
}

const BEAT_COUNT = 8;
const LEVEL_NAMES = ["Meadow", "Cave", "Castle"];
const LIVES = [3, 3, 2, 2, 2, 1, 1, 1];

type DraftOf = (name: string) => GameNotificationDraft;

// Beat index -> draft. Four beats speak, one only reacts; the rest only update
// the state.
const DRAFTS: Record<number, DraftOf> = {
  1: (name) => ({
    urgency: "low",
    ttlMs: 20_000,
    text: `The ${name} path is quiet so far.`,
  }),
  3: (name) => ({
    urgency: "high",
    ttlMs: 4_000,
    text: `A boss jumps out of the ${name}!`,
    affectHint: "surprised",
  }),
  4: () => ({
    urgency: "normal",
    ttlMs: 8_000,
    text: "The boss is still on our tail.",
    affectHint: "angry",
    speak: false,
  }),
  5: () => ({
    urgency: "normal",
    ttlMs: 12_000,
    text: "Down to the last life. That hurt.",
    affectHint: "sad",
  }),
  7: (name) => ({
    urgency: "normal",
    ttlMs: 15_000,
    text: `Level cleared! The ${name} is behind us.`,
    affectHint: "happy",
  }),
};

export function createGameSim(): GameSim {
  let level = 0;
  let next = 0;
  let running = false;

  return {
    start(requested) {
      level = requested;
      next = 0;
      running = true;
    },
    stop() {
      running = false;
    },
    isRunning() {
      return running;
    },
    step() {
      if (!running) {
        return {
          stateText: "No level is running.",
          progress: {
            index: 0,
            total: 0,
            finished: true,
            summary: "No level is running",
          },
        };
      }
      const index = next;
      next += 1;
      const finished = next >= BEAT_COUNT;
      if (finished) running = false;
      const name = LEVEL_NAMES[level - 1] ?? `Level ${level}`;
      const draft = DRAFTS[index];
      const beat: GameBeat = {
        stateText: `Level ${level} (${name}), beat ${index + 1} of ${BEAT_COUNT}. Lives: ${LIVES[index]}. Score: ${(index + 1) * 100}.${finished ? " The level is complete." : ""}`,
        progress: {
          index,
          total: BEAT_COUNT,
          finished,
          summary: `Level ${level}: beat ${index + 1} of ${BEAT_COUNT}`,
        },
      };
      if (draft) beat.notification = draft(name);
      return beat;
    },
  };
}
