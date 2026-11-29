// The data plane between the mock game and the show: one JSON object per text
// frame, game to show only. This module imports nothing so the browser bundle
// and the Node process can both load it as is.

export const GAME_HOST = "127.0.0.1";
export const GAME_PORT = 3003;
export const GAME_EVENTS_PATH = "/events";
/** The origins `/api/chat` allows; the game accepts the same two. */
export const GAME_ALLOWED_ORIGINS: readonly string[] = [
  "http://127.0.0.1:3002",
  "http://localhost:3002",
];
/** The one context key the mock has. */
export const GAME_CONTEXT_KEY = "state";
/**
 * Code points. Chosen so the longest text, fully escaped by the event
 * projection (6 characters per character plus a 29-character wrapper), fits
 * one history slot of CHAT_REPLY_MAX_CHARS.
 */
export const GAME_MAX_TEXT_LENGTH = 180;
export const GAME_MAX_FRAME_CHARS = 4_096;

export type GameUrgency = "low" | "normal" | "high";

export interface GameContextMessage {
  type: "context";
  key: typeof GAME_CONTEXT_KEY;
  text: string;
}

export interface GameNotifyMessage {
  type: "notify";
  /** For correlation in the panel only. */
  id: string;
  /** The game's clock at emission, epoch ms. */
  sentAt: number;
  urgency: GameUrgency;
  ttlMs: number;
  text: string;
  /** A semantic label; the show maps it to a face. */
  affectHint?: string;
  /** `false`: the face only, no spoken line. Needs an `affectHint`. */
  speak?: false;
}

export type GameMessage = GameContextMessage | GameNotifyMessage;

export type GameFrameResult =
  | { success: true; message: GameMessage }
  | { success: false; reason: string };

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;
const AFFECT_HINT_PATTERN = /^[a-z][a-z-]{0,23}$/;
const URGENCIES: readonly string[] = ["low", "normal", "high"];
const MIN_TTL_MS = 1_000;
const MAX_TTL_MS = 60_000;

function fail(reason: string): GameFrameResult {
  return { success: false, reason };
}

/** Validates one frame from the game. Only the known fields are copied out. */
export function parseGameFrame(raw: string): GameFrameResult {
  if (raw.length > GAME_MAX_FRAME_CHARS) {
    return fail(`frame too large (over ${GAME_MAX_FRAME_CHARS} characters)`);
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return fail("frame is not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fail("frame is not a JSON object");
  }
  const frame = value as Record<string, unknown>;

  if (frame.type === "context") {
    if (frame.key !== GAME_CONTEXT_KEY) {
      return fail(`key must be "${GAME_CONTEXT_KEY}"`);
    }
    const text = parseText(frame.text);
    if (typeof text !== "string") return text;
    return {
      success: true,
      message: { type: "context", key: GAME_CONTEXT_KEY, text },
    };
  }

  if (frame.type === "notify") {
    if (typeof frame.id !== "string" || !ID_PATTERN.test(frame.id)) {
      return fail("id must be 1-64 characters of A-Z a-z 0-9 . _ : -");
    }
    if (!isPositiveInteger(frame.sentAt)) {
      return fail("sentAt must be a positive integer of epoch ms");
    }
    if (
      typeof frame.urgency !== "string" ||
      !URGENCIES.includes(frame.urgency)
    ) {
      return fail("urgency must be low, normal, or high");
    }
    if (
      !Number.isInteger(frame.ttlMs) ||
      (frame.ttlMs as number) < MIN_TTL_MS ||
      (frame.ttlMs as number) > MAX_TTL_MS
    ) {
      return fail(`ttlMs must be an integer ${MIN_TTL_MS}-${MAX_TTL_MS}`);
    }
    const text = parseText(frame.text);
    if (typeof text !== "string") return text;
    if (
      frame.affectHint !== undefined &&
      (typeof frame.affectHint !== "string" ||
        !AFFECT_HINT_PATTERN.test(frame.affectHint))
    ) {
      return fail("affectHint must match ^[a-z][a-z-]{0,23}$");
    }
    if (frame.speak !== undefined && frame.speak !== false) {
      return fail("speak must be false when present");
    }
    if (frame.speak === false && frame.affectHint === undefined) {
      return fail("speak false needs an affectHint");
    }
    const message: GameNotifyMessage = {
      type: "notify",
      id: frame.id,
      sentAt: frame.sentAt,
      urgency: frame.urgency as GameUrgency,
      ttlMs: frame.ttlMs as number,
      text,
    };
    if (frame.affectHint !== undefined) message.affectHint = frame.affectHint;
    if (frame.speak === false) message.speak = false;
    return { success: true, message };
  }

  return fail('type must be "context" or "notify"');
}

function isPositiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

/** Flattens whitespace to one line; returns the failure when it is not 1-180 code points. */
function parseText(value: unknown): string | GameFrameResult {
  if (typeof value !== "string") return fail("text must be a string");
  const text = value.replace(/\s+/g, " ").trim();
  const length = [...text].length;
  if (length < 1 || length > GAME_MAX_TEXT_LENGTH) {
    return fail(`text must be 1-${GAME_MAX_TEXT_LENGTH} characters`);
  }
  return text;
}
