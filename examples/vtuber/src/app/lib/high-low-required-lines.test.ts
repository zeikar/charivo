// The lines High-Low always sends, spoken though a viewer writes just after
// one, and though the line before it failed. Each runs the real Director and
// the real game source on a virtual clock, with High-Low's own drafts.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCharivoGameSource,
  type GameFeedEvent,
} from "../../adapters/charivo-game-source";
import {
  createDirector,
  createPushSource,
  type DirectorLogEntry,
  type ShowPlan,
} from "../../director";
import { createFakePort } from "../../director/fake-port";
import type { SpeakResult } from "../../director";
import type { GameNotifyMessage } from "../../game/protocol";
import type { HighLowView, Settlement } from "../../game/high-low/deck";
import { deckStartLine, rankTurn } from "../../game/high-low/salience";
import type { SalienceCandidate } from "../../game/lines";
import { stubs } from "./floor-gating.harness";
import { SHOW_DIRECTOR_CONFIG } from "./show-plan";

const EMPTY_PLAN: ShowPlan = { segments: [] };

/** A bust before any right call, the lowest-ranked of the busts. */
function emptyBust(): SalienceCandidate {
  const view = {
    calls: 5,
    card: { rank: 8, suit: "spades" },
  } as unknown as HighLowView;
  const settlement = {
    outcome: "bust",
    drawn: { rank: 3, suit: "hearts" },
    rungs: [],
    banked: 0,
  } as unknown as Settlement;
  return rankTurn({
    view,
    decision: { action: "higher" } as never,
    kind: null,
    settlement,
  })[0];
}

// Spoken first, on a free floor, and told apart from the line under test.
const first = () => deckStartLine({} as HighLowView, 9);
const opener = () => deckStartLine({} as HighLowView, 2);

function setup(failFirst: boolean) {
  const feed = new Set<(event: GameFeedEvent) => void>();
  const { brain, body } = stubs();
  const source = createCharivoGameSource({
    feed: {
      subscribe(listener) {
        feed.add(listener);
        return () => feed.delete(listener);
      },
    },
    brain,
    body,
    report: () => {},
  });
  const port = createFakePort({
    // The first line, when it fails, fails at once, as a refused TTS does.
    durationMs: (index) => (failFirst && index === 0 ? 1_000 : 6_000),
    respond: (call): SpeakResult =>
      failFirst && call.index === 0
        ? { status: "failed", text: "", error: "tts down" }
        : { status: "completed", text: "ok" },
  });
  const push = createPushSource();
  const log: DirectorLogEntry[] = [];
  const director = createDirector({
    port,
    plan: EMPTY_PLAN,
    config: { ...SHOW_DIRECTOR_CONFIG, idleAfterMs: 600_000 },
    sources: [source, push],
  });
  director.subscribe((_snapshot, added) => log.push(...added));
  director.start();
  let n = 0;
  return {
    log,
    port,
    push,
    notify(candidate: SalienceCandidate) {
      const message = {
        ...candidate.draft,
        type: "notify",
        id: `n${++n}`,
        sentAt: Date.now(),
      } as GameNotifyMessage;
      for (const listener of feed) listener({ kind: "message", message });
    },
    stop: () => director.stop(),
  };
}

const ignored = (entry: DirectorLogEntry) =>
  entry.kind === "decision" && entry.decision.kind === "ignore";

describe("High-Low's required lines under a viewer's message and a failed line", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const LINES: [string, () => SalienceCandidate][] = [
    ["the next round's opener", opener],
    ["a bust before any right call", emptyBust],
  ];
  const starts = (log: DirectorLogEntry[]) =>
    log.flatMap((entry) =>
      entry.kind === "line-start"
        ? [
            {
              at: entry.at,
              source: entry.line.source,
              text: entry.line.input.text,
            },
          ]
        : [],
    );

  it.each(LINES)(
    "speaks %s ahead of a viewer's message that arrives while it waits out the line interval",
    async (_name, line) => {
      const show = setup(false);
      const t0 = Date.now();
      show.notify(first());
      // The first line is over at 6 s, so the floor is free when the game
      // sends, and the 9 s line interval holds the line until 9 s.
      await vi.advanceTimersByTimeAsync(7_000);
      show.notify(line());
      await vi.advanceTimersByTimeAsync(1_000);
      show.push.push({ kind: "chat", viewer: "ann", text: "Hello Haru" });
      await vi.advanceTimersByTimeAsync(60_000);
      const spoken = starts(show.log);
      expect(spoken.map(({ source }) => source)).toEqual([
        "agent",
        "agent",
        "chat",
      ]);
      expect(spoken[1].text).toContain(line().draft.text);
      expect(spoken[1].at - t0).toBe(9_000);
      expect(show.port.interruptCalls).toBe(0);
      expect(
        show.log.filter(
          (entry) => entry.kind === "line-dropped" || ignored(entry),
        ),
      ).toEqual([]);
      await show.stop();
    },
  );

  it.each(LINES)(
    "speaks %s sent just after a line that failed, once the failure backoff is out",
    async (_name, line) => {
      const show = setup(true);
      const t0 = Date.now();
      show.notify(first());
      // The first line has failed by 1 s; the Director then waits 14 s from
      // its start, which an old 10 s TTL sent at 2.2 s would not outlive.
      await vi.advanceTimersByTimeAsync(2_200);
      expect(
        show.log.some(
          (entry) =>
            entry.kind === "line-end" && entry.result.status === "failed",
        ),
      ).toBe(true);
      show.notify(line());
      await vi.advanceTimersByTimeAsync(60_000);
      const spoken = starts(show.log);
      expect(spoken).toHaveLength(2);
      expect(spoken[1].text).toContain(line().draft.text);
      expect(spoken[1].at - t0).toBe(14_000);
      expect(show.port.interruptCalls).toBe(0);
      expect(show.log.filter(ignored)).toEqual([]);
      await show.stop();
    },
  );
});
