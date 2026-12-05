// The data plane between the game and the show: one JSON object per text
// frame. The game sends context, notify and board frames; the show answers
// with show and line frames, so the game can wait for a line it asked for.
// This module imports only the board rules, which import nothing, so the
// browser bundle and the Node process can both load it as is.
import { cellLabel, parseCellLabel } from "./minesweeper/board.ts";

export const GAME_HOST = "127.0.0.1";
export const GAME_PORT = 3003;
export const GAME_EVENTS_PATH = "/events";
/** The origins `/api/chat` allows; the game accepts the same two. */
export const GAME_ALLOWED_ORIGINS: readonly string[] = [
  "http://127.0.0.1:3002",
  "http://localhost:3002",
];
/** The one context key the game has. */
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

/**
 * The whole board for the UI, sent on change and on connect. It is not a
 * `GameMessage`: the show's feed and activity log never see it.
 */
export interface GameBoardFrame {
  type: "board";
  /** The board's revision; it only grows within one board. */
  rev: number;
  cols: number;
  rows: number;
  mines: number;
  /**
   * Row-major, one character per cell: `.` hidden, `F` flagged (on a won
   * board, every mine), `*` a mine shown after a loss, `0`-`8` open with that
   * many adjacent mines.
   */
  cells: string;
  status: "playing" | "won" | "lost" | "canceled";
  /** The cell the player is about to reveal, as a label such as "D4". */
  pending?: string;
}

/** Every frame the UI draws from; one member per game. */
export type GameViewFrame = GameBoardFrame;

export type GameFrameResult =
  | { success: true; message: GameMessage }
  | { success: true; view: GameViewFrame }
  | { success: false; reason: string };

/** The show reports a running show on or off. */
export interface GameShowFrame {
  type: "show";
  running: boolean;
}

/** The fate of one spoken notify: the show started it, or it is over. */
export interface GameLineFrame {
  type: "line";
  /** The id of the notify the line was made for. */
  id: string;
  state: "started" | "over";
}

export type ShowFrameResult =
  | { success: true; frame: GameShowFrame | GameLineFrame }
  | { success: false; reason: string };

/** A show frame is a few dozen characters; this bounds what the game parses. */
export const SHOW_MAX_FRAME_CHARS = 128;

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;
const AFFECT_HINT_PATTERN = /^[a-z][a-z-]{0,23}$/;
const URGENCIES: readonly string[] = ["low", "normal", "high"];
const MIN_TTL_MS = 1_000;
const MAX_TTL_MS = 60_000;
const MAX_BOARD_SIDE = 30;
const BOARD_CELLS_PATTERN = /^[.F*0-8]*$/;
const BOARD_STATUSES: readonly string[] = [
  "playing",
  "won",
  "lost",
  "canceled",
];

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

  if (frame.type === "board") return parseBoardFrame(frame);

  return fail('type must be "context", "notify", or "board"');
}

/** Validates one frame from the show. Only the known fields are copied out. */
export function parseShowFrame(raw: string): ShowFrameResult {
  if (raw.length > SHOW_MAX_FRAME_CHARS) {
    return showFail(
      `frame too large (over ${SHOW_MAX_FRAME_CHARS} characters)`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return showFail("frame is not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return showFail("frame is not a JSON object");
  }
  const frame = value as Record<string, unknown>;

  if (frame.type === "show") {
    if (typeof frame.running !== "boolean") {
      return showFail("running must be a boolean");
    }
    return { success: true, frame: { type: "show", running: frame.running } };
  }

  if (frame.type === "line") {
    if (typeof frame.id !== "string" || !ID_PATTERN.test(frame.id)) {
      return showFail("id must be 1-64 characters of A-Z a-z 0-9 . _ : -");
    }
    if (frame.state !== "started" && frame.state !== "over") {
      return showFail("state must be started or over");
    }
    return {
      success: true,
      frame: { type: "line", id: frame.id, state: frame.state },
    };
  }

  return showFail('type must be "show" or "line"');
}

function showFail(reason: string): ShowFrameResult {
  return { success: false, reason };
}

function parseBoardFrame(frame: Record<string, unknown>): GameFrameResult {
  if (!Number.isSafeInteger(frame.rev) || (frame.rev as number) < 0) {
    return fail("rev must be a non-negative integer");
  }
  if (!isBoardSide(frame.cols)) {
    return fail(`cols must be an integer 1-${MAX_BOARD_SIDE}`);
  }
  if (!isBoardSide(frame.rows)) {
    return fail(`rows must be an integer 1-${MAX_BOARD_SIDE}`);
  }
  const total = frame.cols * frame.rows;
  if (
    !Number.isInteger(frame.mines) ||
    (frame.mines as number) < 0 ||
    (frame.mines as number) > total
  ) {
    return fail(`mines must be an integer 0-${total}`);
  }
  if (
    typeof frame.cells !== "string" ||
    frame.cells.length !== total ||
    !BOARD_CELLS_PATTERN.test(frame.cells)
  ) {
    return fail(`cells must be ${total} characters of . F * 0-8`);
  }
  if (
    typeof frame.status !== "string" ||
    !BOARD_STATUSES.includes(frame.status)
  ) {
    return fail("status must be playing, won, lost, or canceled");
  }
  const board: GameBoardFrame = {
    type: "board",
    rev: frame.rev as number,
    cols: frame.cols,
    rows: frame.rows,
    mines: frame.mines as number,
    cells: frame.cells,
    status: frame.status as GameBoardFrame["status"],
  };
  if (frame.pending !== undefined) {
    // Labels name 26 columns at most, so a wider board's far columns have none.
    const pos =
      typeof frame.pending === "string" ? parseCellLabel(frame.pending) : null;
    if (
      pos === null ||
      pos.col >= board.cols ||
      pos.row >= board.rows ||
      cellLabel(pos.col, pos.row) !== frame.pending
    ) {
      return fail("pending must be a cell label on the board");
    }
    board.pending = frame.pending;
  }
  return { success: true, view: board };
}

function isBoardSide(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= 1 &&
    (value as number) <= MAX_BOARD_SIDE
  );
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
