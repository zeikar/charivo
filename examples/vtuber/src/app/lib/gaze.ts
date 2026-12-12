import type { GazeCoordinates } from "@charivo/core";
import type { DirectorLogEntry, Line, LineSource } from "../../director";
import type { GameViewFrame } from "../../game/protocol";

export type GazeTarget =
  /** The viewers: straight out of the picture. */
  | { kind: "camera" }
  | { kind: "chat" }
  | { kind: "board" }
  | { kind: "cell"; label: string };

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
  board: { playing: boolean; pending?: string; boomCell?: string } | null;
  sinceSuperChatMs: number;
  sinceBoomMs: number;
}

/** What gaze needs of a game's view, whichever game sends it. */
export interface GazeBoard {
  playing: boolean;
  /** The cell the next move lands on, while it is pending. */
  pending?: string;
  /** The move just made lost. */
  lost: boolean;
}

/**
 * A board's pending pick is its cell; a High-Low call is the next card until
 * it turns, and a bust is the loss to stare at.
 */
export function gazeBoard(view: GameViewFrame | null): GazeBoard | null {
  if (!view) return null;
  if (view.type === "board") {
    return {
      playing: view.status === "playing",
      pending: view.pending,
      lost: view.status === "lost",
    };
  }
  return {
    playing: view.status === "playing",
    pending:
      view.pending !== undefined && view.outcome === undefined
        ? "next"
        : undefined,
    lost: view.outcome === "bust",
  };
}

const CAMERA: GazeTarget = { kind: "camera" };
const CHAT: GazeTarget = { kind: "chat" };

const SUPER_CHAT_GLANCE_MS = 1_200;
const BOOM_STARE_MS = 1_500;

/** True in the last `lengthMs` of every `everyMs`. */
function glancing(elapsedMs: number, everyMs: number, lengthMs: number) {
  return elapsedMs % everyMs >= everyMs - lengthMs;
}

/** Where Haru looks, from what the show is doing. */
export function gazeTarget(scene: GazeScene): GazeTarget {
  const { phase, source, elapsedMs, board } = scene;
  const onBoard: GazeTarget | null = board && { kind: "board" };

  if (onBoard && scene.sinceBoomMs < BOOM_STARE_MS) {
    return board?.boomCell !== undefined
      ? { kind: "cell", label: board.boomCell }
      : onBoard;
  }
  // Whatever she is saying: a pick is up for a few seconds, and its
  // announcement is a short line that often comes during another.
  if (board?.pending !== undefined) {
    return { kind: "cell", label: board.pending };
  }
  if (scene.sinceSuperChatMs < SUPER_CHAT_GLANCE_MS) return CHAT;

  // Her own play: what a game event reported, or what she says unprompted
  // while a board is on.
  const aboutPlay =
    onBoard &&
    (source === "agent" || (source === "idle" && board?.playing === true));

  if (phase === "thinking") {
    // The seconds a reply takes pass as reading what it answers.
    if (source === "chat") return CHAT;
    return aboutPlay ? onBoard : CAMERA;
  }
  if (phase === "speaking") {
    if (source === "chat") {
      return glancing(elapsedMs, 5_000, 900) ? CHAT : CAMERA;
    }
    if (aboutPlay) return glancing(elapsedMs, 4_800, 2_600) ? CAMERA : onBoard;
    return CAMERA;
  }
  if (onBoard && board?.playing) return onBoard;
  // Short enough for the 3 s of silence a show leaves between lines.
  return glancing(elapsedMs, 2_600, 1_200) ? CHAT : CAMERA;
}

export function sameTarget(a: GazeTarget, b: GazeTarget): boolean {
  return (
    a.kind === b.kind &&
    (a.kind !== "cell" || b.kind !== "cell" || a.label === b.label)
  );
}

/** Shorter looks read as twitching. */
const MIN_DWELL_MS = 700;

export interface GazeInput {
  /** The Director's line in flight. */
  line: Line | null;
  /** Whether audio is playing. */
  speaking: boolean;
  board: GazeBoard | null;
  entries: readonly DirectorLogEntry[];
}

/** Follows one show and says, step by step, where Haru looks. */
export function createGazeTracker() {
  let phaseKey = "";
  let phaseSince = 0;
  let spokenLine: string | null = null;
  let lastBoard: GazeBoard | null = null;
  let lastPick: string | undefined;
  let boomAt = -Infinity;
  let shown: { target: GazeTarget; since: number } | null = null;

  function read(now: number, input: GazeInput): GazeScene {
    const { line, speaking, board } = input;
    if (line && speaking) spokenLine = line.id;
    // A line whose audio has ended is over, though it settles a moment later.
    const open = line !== null && (speaking || line.id !== spokenLine);
    const phase = !open ? "silent" : speaking ? "speaking" : "thinking";
    const key = `${phase}:${open ? line.id : ""}`;
    if (key !== phaseKey) {
      phaseKey = key;
      phaseSince = now;
    }

    if (board?.playing && !lastBoard?.playing) lastPick = undefined;
    if (board?.pending !== undefined) lastPick = board.pending;
    // Seen happen, not first seen lost: a bust leaves its deck playing.
    if (board?.lost && lastBoard?.playing && !lastBoard.lost) boomAt = now;
    lastBoard = board;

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
      board: board && {
        playing: board.playing,
        pending: board.pending,
        boomCell: lastPick,
      },
      sinceSuperChatMs: now - (superChat?.at ?? -Infinity),
      sinceBoomMs: now - boomAt,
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
