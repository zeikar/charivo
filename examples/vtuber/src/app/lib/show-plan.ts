import {
  DEFAULT_DIRECTOR_CONFIG,
  type DirectorConfig,
  type ShowPlan,
  type Segment,
} from "../../director";

// The opening and topic durations add up to at least ten minutes, so the
// ending cannot start before 600,000 ms however fast the lines go.
export const DEFAULT_SHOW_PLAN: ShowPlan = {
  segments: [
    {
      kind: "opening",
      title: "Hello, everyone",
      cue: "The stream is starting. Greet the viewers warmly, introduce yourself, and tell them it is a cozy chat stream today.",
      durationMs: 60_000,
    },
    {
      kind: "topic",
      title: "Favorite foods",
      cue: "Move on to food. Talk about a dish you love and what makes it a comfort food for you.",
      durationMs: 180_000,
    },
    {
      kind: "topic",
      title: "A recent trip",
      cue: "Change the topic to a short trip you took recently. Share one place you visited and one small moment you remember.",
      durationMs: 180_000,
    },
    {
      kind: "topic",
      title: "Cozy games",
      cue: "Switch over to cozy games. Talk about a relaxing game you have been playing and why it helps you unwind.",
      durationMs: 180_000,
    },
    {
      kind: "ending",
      title: "Goodbye",
      cue: "The stream is ending. Thank the viewers for hanging out and say a warm goodbye until next time.",
    },
  ],
};

/** While the show is in this segment, the app starts boards on the live game. */
export const MINESWEEPER_SEGMENT: Segment = {
  kind: "topic",
  title: "Playing Minesweeper",
  cue: "Time for Minesweeper. You are playing your own board on stream now, so talk the viewers through how it is going, based on the latest game update.",
  durationMs: 540_000,
};

// Chosen at Start when the live game is connected and Minesweeper is the pick
// or the board in play. The opening and the segment add up to ten minutes, as
// in the default plan.
export const MINESWEEPER_SHOW_PLAN: ShowPlan = {
  segments: [
    DEFAULT_SHOW_PLAN.segments[0],
    MINESWEEPER_SEGMENT,
    DEFAULT_SHOW_PLAN.segments[DEFAULT_SHOW_PLAN.segments.length - 1],
  ],
};

/**
 * While the show is in this segment, the app starts decks on the live game. The
 * cue is the segment's first line and only announces the game; the deck's own
 * opening line follows it.
 */
export const HIGH_LOW_SEGMENT: Segment = {
  kind: "topic",
  title: "Playing High-Low",
  cue: "Time for High-Low. Tell the viewers you are about to play it, on stream, and how it goes: on each turn you call, higher or lower, what the next card will be, and you bank your points before a run busts. Only announce the game; do not mention any card, or say how it is going yet.",
  durationMs: 540_000,
};

// Chosen at Start when the live game is connected and High-Low is the pick or
// the deck in play. Ten minutes before the ending, as in the default plan.
export const HIGH_LOW_SHOW_PLAN: ShowPlan = {
  segments: [
    DEFAULT_SHOW_PLAN.segments[0],
    HIGH_LOW_SEGMENT,
    DEFAULT_SHOW_PLAN.segments[DEFAULT_SHOW_PLAN.segments.length - 1],
  ],
};

export const SHOW_DIRECTOR_CONFIG: DirectorConfig = {
  ...DEFAULT_DIRECTOR_CONFIG,
  // Show pacing. A line makes two chat requests, the talker's reply and then
  // its classification, which the line waits for; a line about a game event
  // makes only the first. With chat quiet, idle talk starts 8 s after the
  // last line ends, but never sooner than 9 s after the last one started
  // (14 s after a failed line), so short lines and back-to-back chat answers
  // leave room. The 8 s outlasts High-Low's silent cards, which turn about
  // 2.2 s apart: a shorter wait filled them with idle talk, so a style that
  // talks about fewer cards spoke no less. The cost is a pause of about 8 s
  // in a talk segment with chat quiet. These values space lines; they do not
  // count or limit requests, and they make no claim about the provider's
  // quota.
  idleAfterMs: 8_000,
  minLineIntervalMs: 9_000,
  failedLineBackoffMs: 14_000,
  // Both games pace their own lines (Minesweeper by the outbox's spoken gap,
  // High-Low by waiting for each line to end), so the cooldown only stops a
  // burst. High-Low leaves as little as 1 s between two lines: a call's
  // result can follow a quickly finished announcement by the pending
  // minimum alone. The cooldown sits 250 ms under that, since the Director
  // times each event as its frame arrives, not as the game sends it.
  agentCooldownMs: 750,
};

/** "Topic 2 of 3: A recent trip" — topics are counted apart from the opening and ending. */
export function describeSegment(plan: ShowPlan, index: number): string {
  const segment = plan.segments[index];
  if (segment.kind === "opening") return `Opening: ${segment.title}`;
  if (segment.kind === "ending") return `Ending: ${segment.title}`;
  const topics = plan.segments.filter((s) => s.kind === "topic").length;
  const number = plan.segments
    .slice(0, index + 1)
    .filter((s) => s.kind === "topic").length;
  return `Topic ${number} of ${topics}: ${segment.title}`;
}
