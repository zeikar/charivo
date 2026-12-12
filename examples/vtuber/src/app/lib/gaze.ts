import type { GazeCoordinates } from "@charivo/core";
import type { DirectorLogEntry, Line, LineSource } from "../../director";

export type GazeTarget =
  /** The viewers: straight out of the picture. */
  { kind: "camera" } | { kind: "chat" };

export interface GazeScene {
  /**
   * What Haru is doing about the line in flight: working out what to say,
   * saying it, or neither.
   */
  phase: "thinking" | "speaking" | "silent";
  /** What the line in flight answers; null while silent. */
  source: LineSource | null;
  /** How long the phase has lasted. */
  elapsedMs: number;
  sinceSuperChatMs: number;
}

const CAMERA: GazeTarget = { kind: "camera" };
const CHAT: GazeTarget = { kind: "chat" };

const SUPER_CHAT_GLANCE_MS = 1_200;

/** True in the last `lengthMs` of every `everyMs`. */
function glancing(elapsedMs: number, everyMs: number, lengthMs: number) {
  return elapsedMs % everyMs >= everyMs - lengthMs;
}

/** Where Haru looks, from what the show is doing. */
export function gazeTarget(scene: GazeScene): GazeTarget {
  const { phase, source, elapsedMs } = scene;

  if (scene.sinceSuperChatMs < SUPER_CHAT_GLANCE_MS) return CHAT;

  if (phase === "thinking") {
    // The seconds a reply takes pass as reading what it answers.
    return source === "chat" ? CHAT : CAMERA;
  }
  if (phase === "speaking") {
    if (source === "chat") {
      return glancing(elapsedMs, 5_000, 900) ? CHAT : CAMERA;
    }
    return CAMERA;
  }
  // Short enough for the 3 s of silence a show leaves between lines.
  return glancing(elapsedMs, 2_600, 1_200) ? CHAT : CAMERA;
}

export function sameTarget(a: GazeTarget, b: GazeTarget): boolean {
  return a.kind === b.kind;
}

/** Shorter looks read as twitching. */
const MIN_DWELL_MS = 700;

export interface GazeInput {
  /** The Director's line in flight. */
  line: Line | null;
  /** Whether audio is playing. */
  speaking: boolean;
  entries: readonly DirectorLogEntry[];
}

/** Follows one show and says, step by step, where Haru looks. */
export function createGazeTracker() {
  let phaseKey = "";
  let phaseSince = 0;
  let spokenLine: string | null = null;
  let shown: { target: GazeTarget; since: number } | null = null;

  function read(now: number, input: GazeInput): GazeScene {
    const { line, speaking } = input;
    if (line && speaking) spokenLine = line.id;
    // A line whose audio has ended is over, though it settles a moment later.
    const open = line !== null && (speaking || line.id !== spokenLine);
    const phase = !open ? "silent" : speaking ? "speaking" : "thinking";
    const key = `${phase}:${open ? line.id : ""}`;
    if (key !== phaseKey) {
      phaseKey = key;
      phaseSince = now;
    }

    const superChat = input.entries.findLast(
      (entry) =>
        entry.kind === "decision" &&
        entry.event.kind === "chat" &&
        entry.event.highlighted === true,
    );
    return {
      phase,
      source: open ? line.source : null,
      elapsedMs: now - phaseSince,
      sinceSuperChatMs: now - (superChat?.at ?? -Infinity),
    };
  }

  return {
    step(now: number, input: GazeInput): GazeTarget {
      const wanted = gazeTarget(read(now, input));
      if (
        !shown ||
        (!sameTarget(shown.target, wanted) && now - shown.since >= MIN_DWELL_MS)
      ) {
        shown = { target: wanted, since: now };
      }
      return shown.target;
    },
  };
}

interface Point {
  x: number;
  y: number;
}

// Short of a full turn, so the far side of the picture does not pin her eyes to
// their corners; the head follows only slightly, so much less than this hardly
// shows.
const MAX_TURN = 0.85;

/**
 * The direction from Haru's eyes to a point on the page. `reach` is the
 * distance at which she turns all the way she is let.
 */
export function gazeToward(
  eyes: Point,
  target: Point,
  reach: number,
): GazeCoordinates {
  const turn = (distance: number) =>
    Math.max(-1, Math.min(1, distance / reach)) * MAX_TURN;
  // The page's y grows downward, a gaze's upward.
  return { x: turn(target.x - eyes.x), y: turn(eyes.y - target.y) };
}
