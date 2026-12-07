// Runs a real game brain against the real Director on a virtual clock, for the
// floor-gated play simulations. The game's frames go through the real game
// source into createDirector with the show's own config, and the line reports
// come straight back into the game. The first task starts as the plan's game
// segment begins, and each next one NEXT_BOARD_DELAY_MS after the last ends,
// when the gate allows (every start goes ahead with no gate).
// Call it inside vi.useFakeTimers().

import { vi } from "vitest";
import type { ConversationBrain } from "@charivo/core";
import {
  createDirector,
  type CharacterPort,
  type DirectorLogEntry,
  type ExternalShowEvent,
  type Segment,
  type ShowEvent,
  type ShowEventSource,
  type ShowPlan,
} from "../../director";
import { createFakePort } from "../../director/fake-port";
import {
  createCharivoGameSource,
  type GameFeedEvent,
  type GameSourceReport,
} from "../../adapters/charivo-game-source";
import { A2A_METHOD_SEND_MESSAGE, A2A_VERSION } from "../../game/a2a";
import { createGameBrain, type GameModule } from "../../game/brain";
import { GATED_TTL_MS, WAITED_TTL_MS } from "../../game/lines";
import {
  parseGameFrame,
  type GameNotifyMessage,
  type GameViewFrame,
} from "../../game/protocol";
import { NEXT_BOARD_DELAY_MS } from "./board-autoplay";
import type { GameStartRequest } from "./game-task-client";
import { createLineHints } from "./line-hints";
import { createLineReports } from "./line-reports";
import { SHOW_DIRECTOR_CONFIG } from "./show-plan";

// The show that owns every wait; the reports are made in its name.
export const SHOW = { show: "running" };

// 2.7 s before a game line is spoken (the reply's median 2.2 s on
// gpt-5.6-terra and the local voice's first audio; a game line skips the
// classification), then 9-14 s of audio, varied by line: what a live show
// measured on 2026-12-04.
export function lineDurationMs(index: number): number {
  return 2_700 + 9_000 + ((index * 2_300) % 5_000);
}

// The audio term repeats every 50 lines.
export const LONGEST_LINE_MS = Math.max(
  ...Array.from({ length: 50 }, (_, index) => lineDurationMs(index)),
);

export type Sent =
  | { at: number; view: GameViewFrame }
  | { at: number; notify: GameNotifyMessage };

/** What became of one spoken notify in the Director. */
export interface Fate<K extends string> {
  sentIndex: number;
  message: GameNotifyMessage;
  kind: K;
  start: Extract<DirectorLogEntry, { kind: "line-start" }> | null;
  end: Extract<DirectorLogEntry, { kind: "line-end" }> | null;
  /** Set when the Director dropped the line from its queue unspoken. */
  dropped: Extract<DirectorLogEntry, { kind: "line-dropped" }> | null;
}

/** A conversation brain that writes nothing, and a face that resolves nothing. */
export function stubs() {
  const brain: Pick<ConversationBrain, "submit"> = {
    submit: () => ({
      id: "m",
      done: Promise.resolve({ status: "silent" }),
      cancel: async () => {},
    }),
  };
  return { brain, body: { react: () => ({ resolved: {}, release() {} }) } };
}

export interface FloorGatingOptions<K extends string> {
  plan: ShowPlan;
  /** The index of the plan's game segment. */
  segment: number;
  /** The game modules, given the list each turn's decision request goes into. */
  games: (requests: number[]) => GameModule[];
  /** The start request, or a builder given the task's 1-based round in the show. */
  start: GameStartRequest | ((round: number) => GameStartRequest);
  /**
   * Asked at each start, the first included, with the tasks ended so far and
   * the segment time left at that moment; a start it refuses is the show's
   * last. With none, every start goes ahead.
   */
  gate?: (ended: number, segmentLeftMs: number) => boolean;
  /** Whether a view frame ends its task. */
  ends: (view: GameViewFrame) => boolean;
  /** A spoken notify's kind; a line the game does not wait for is "routine". */
  lineKind: (message: GameNotifyMessage) => K;
  /**
   * How long the line at speak call `index` plays; `classified` is true for a
   * line with no game affect hint, which the show classifies before speaking.
   * Defaults to `lineDurationMs`.
   */
  lineDurationMs?: (index: number, classified: boolean) => number;
  /** Extra sources for the Director, after the game source. */
  sources?: readonly ShowEventSource<ExternalShowEvent>[];
}

function durationOf(segment: Segment): number {
  if (segment.kind === "ending") throw new Error("the ending has no duration");
  return segment.durationMs;
}

export function runGame<K extends string>(
  seeds: readonly number[],
  options: FloorGatingOptions<K>,
) {
  const { plan, segment } = options;
  const segmentStartsAt = plan.segments
    .slice(0, segment)
    .reduce((sum, s) => sum + durationOf(s), 0);
  const segmentLengthMs = durationOf(plan.segments[segment]);
  const segmentEndsAt = segmentStartsAt + segmentLengthMs;
  const sent: Sent[] = [];
  const requests: number[] = [];
  // Each task's terminal frame, in the order the tasks ended.
  const ends: { at: number; view: GameViewFrame }[] = [];
  // When each task started, in order.
  const starts: number[] = [];
  const log: DirectorLogEntry[] = [];
  const reports: GameSourceReport[] = [];
  const feed = new Set<(event: GameFeedEvent) => void>();
  // Each game event the source emits, to its notify id.
  const tracked = new Map<ShowEvent, string>();
  const left = [...seeds];
  let tasks = 0;
  let rpcs = 0;
  // No further start will come: the gate refused, or no seed is left to ask.
  let noMore = false;

  const game = createGameBrain({
    now: () => Date.now(),
    newTaskId: () => `task-${++tasks}`,
    newSeed: () => {
      const seed = left.shift();
      if (seed === undefined) throw new Error("no seed left");
      return seed;
    },
    games: options.games(requests),
    send(raw) {
      const parsed = parseGameFrame(raw);
      if (!parsed.success) throw new Error(`invalid frame: ${raw}`);
      const at = Date.now();
      if ("view" in parsed) {
        sent.push({ at, view: parsed.view });
        if (options.ends(parsed.view)) {
          ends.push({ at, view: parsed.view });
          if (options.gate !== undefined || left.length > 0) {
            setTimeout(startTask, NEXT_BOARD_DELAY_MS);
          } else {
            noMore = true;
          }
        }
        return;
      }
      const { message } = parsed;
      if (message.type === "notify" && message.speak !== false) {
        sent.push({ at, notify: message });
      }
      for (const listener of feed) listener({ kind: "message", message });
    },
    listener: () => SHOW,
  });

  function startTask() {
    const now = Date.now();
    const { gate } = options;
    if (gate !== undefined) {
      if (!gate(ends.length, segmentEndsAt - (now - showStartedAt))) {
        noMore = true;
        return;
      }
      if (left.length === 0) {
        throw new Error(
          `the gate allowed a start with no seed left (${seeds.length} given)`,
        );
      }
    }
    starts.push(now);
    const request =
      typeof options.start === "function"
        ? options.start(starts.length)
        : options.start;
    const response = game.handleRpc(
      JSON.stringify({
        jsonrpc: "2.0",
        id: ++rpcs,
        method: A2A_METHOD_SEND_MESSAGE,
        params: {
          message: {
            messageId: `m${rpcs}`,
            role: "ROLE_USER",
            parts: [{ text: request.text }, { data: request.data }],
          },
        },
      }),
      A2A_VERSION,
    );
    const state =
      "result" in response &&
      (response.result as { task?: { status: { state: string } } }).task?.status
        .state;
    if (state !== "TASK_STATE_WORKING") {
      throw new Error(`task did not start: ${JSON.stringify(response)}`);
    }
  }

  const lines = createLineReports({
    line: (id, state) => game.line(id, state, SHOW),
    show: (running) => {
      if (!running) game.release(SHOW);
    },
    floor: (busy) => game.floor(busy, SHOW),
  });
  const { brain, body } = stubs();
  // Found as the show finds it: the source remembers each event's hint, and
  // the port looks it up as the line starts.
  const hints = createLineHints();
  const source = createCharivoGameSource({
    feed: {
      subscribe(listener) {
        feed.add(listener);
        return () => feed.delete(listener);
      },
    },
    brain,
    body,
    report: (entry) => reports.push(entry),
    onHint: hints.remember,
    onEvent(id, event) {
      tracked.set(event, id);
      lines.track(id, event);
    },
  });
  const duration = options.lineDurationMs ?? lineDurationMs;
  // Read synchronously inside speak(), just after the line's hint was looked up.
  const fake = createFakePort({
    durationMs: (index) => duration(index, hints.current() === undefined),
  });
  const port: CharacterPort = {
    speak(input) {
      hints.start(input);
      return fake.speak(input);
    },
    interrupt: () => fake.interrupt(),
  };
  const director = createDirector({
    port,
    plan,
    config: SHOW_DIRECTOR_CONFIG,
    sources: [source, ...(options.sources ?? [])],
  });
  director.subscribe((snapshot, entries) => {
    log.push(...entries);
    lines.onDirector(snapshot, entries);
  });

  const showStartedAt = Date.now();
  director.start();
  setTimeout(startTask, segmentStartsAt);

  async function play() {
    await finish(runToEnd);
  }

  /**
   * Plays until every started task has ended and no further start will come,
   * then the settle tail. It does not throw for unused seeds or a run past the
   * segment's end: a deck whose `over` frame comes after the segment's end is
   * one the app would have canceled, and the caller counts it so.
   */
  async function playOut() {
    await finish(runUntilNoMore);
  }

  async function finish(run: () => Promise<void>) {
    try {
      await run();
    } finally {
      // Also when the run throws, so a cut run leaves no timers behind.
      await director.stop();
      game.close();
    }
  }

  async function runUntilNoMore() {
    // Only a hang guard: a task that never ends would otherwise spin forever.
    // A deck ending after the segment's end is legitimate and not an error, so
    // the cap sits several segment lengths past it.
    const giveUpAt = showStartedAt + segmentEndsAt + 5 * segmentLengthMs;
    while (!noMore || ends.length < starts.length) {
      if (Date.now() >= giveUpAt) throw new Error("a task never ended");
      await vi.advanceTimersByTimeAsync(5_000);
    }
    await settle();
  }

  // Until the last task's end line has had every chance to be spoken; that
  // tail runs on whatever segment the show is in by then.
  async function settle() {
    // The longer of the games' TTLs: a High-Low line may wait out its own.
    const settleMs = Math.max(GATED_TTL_MS, WAITED_TTL_MS) + LONGEST_LINE_MS;
    const from = ends.length > 0 ? ends[ends.length - 1].at : Date.now();
    while (Date.now() < from + settleMs) {
      await vi.advanceTimersByTimeAsync(5_000);
    }
  }

  async function runToEnd() {
    while (ends.length < seeds.length) {
      if (Date.now() - showStartedAt >= segmentEndsAt) {
        throw new Error(
          `the run left the game segment with ${seeds.length - ends.length} of ${seeds.length} tasks not ended`,
        );
      }
      await vi.advanceTimersByTimeAsync(5_000);
    }
    await settle();
  }

  /** What became of every spoken notify, in send order. */
  function fates(): Fate<K>[] {
    const byLine = new Map<string, string>();
    for (const entry of log) {
      if (entry.kind !== "decision" || entry.decision.kind === "ignore") {
        continue;
      }
      const id = tracked.get(entry.event);
      if (id !== undefined) byLine.set(entry.decision.line.id, id);
    }
    const out = new Map<string, Fate<K>>();
    sent.forEach((record, index) => {
      if (!("notify" in record)) return;
      const { notify } = record;
      out.set(notify.id, {
        sentIndex: index,
        message: notify,
        kind: options.lineKind(notify),
        start: null,
        end: null,
        dropped: null,
      });
    });
    for (const entry of log) {
      if (
        entry.kind !== "line-start" &&
        entry.kind !== "line-end" &&
        entry.kind !== "line-dropped"
      ) {
        continue;
      }
      const id = byLine.get(entry.line.id);
      const fate = id === undefined ? undefined : out.get(id);
      if (fate === undefined) continue;
      if (entry.kind === "line-start") fate.start = entry;
      else if (entry.kind === "line-end") fate.end = entry;
      else fate.dropped = entry;
    }
    return [...out.values()];
  }

  return {
    sent,
    requests,
    ends,
    starts,
    log,
    reports,
    play,
    playOut,
    fates,
    showStartedAt,
    segmentStartsAt,
    segmentEndsAt,
    ignoredReasons: () =>
      log.flatMap((entry) =>
        entry.kind === "decision" &&
        tracked.has(entry.event) &&
        entry.decision.kind === "ignore"
          ? [entry.decision.reason]
          : [],
      ),
  };
}

export type Run<K extends string> = ReturnType<typeof runGame<K>>;

/** The first view frame sent after the record at `index`, or null. */
export function frameAfter(run: { sent: readonly Sent[] }, index: number) {
  for (const record of run.sent.slice(index + 1)) {
    if ("view" in record) return record;
  }
  return null;
}

/** The last view frame sent before `at`, or null. */
export function frameBefore(run: { sent: readonly Sent[] }, at: number) {
  let found: Extract<Sent, { view: GameViewFrame }> | null = null;
  for (const record of run.sent) {
    if (record.at >= at) break;
    if ("view" in record) found = record;
  }
  return found;
}

/** The routine game lines that ended at `at` after starting earlier. */
export function routineLinesEndingAt<K extends string>(
  fates: readonly Fate<K>[],
  at: number,
) {
  return fates.filter(
    (fate) =>
      fate.kind === "routine" &&
      fate.start !== null &&
      fate.start.at < at &&
      fate.end?.at === at,
  );
}
