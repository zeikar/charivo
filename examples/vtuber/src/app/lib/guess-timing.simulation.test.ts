// Pins floor-gated play against the real Director. The real game brain plays
// seeded intermediate boards in Haru's style; its frames go through the real
// game source into createDirector with the show's own config, and the line
// reports come straight back into the game, all on a virtual clock. A gated
// line (the guess announcement, a big cascade's line, a board's end line)
// never starts after the frame it gates and is over by the time that frame
// lands, a guess never begins while a game line she started earlier is still
// being spoken, and no game line is refused for arriving too soon
// (`source-cooldown`) or too late (`expired`).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDirector,
  createPushSource,
  type DirectorLogEntry,
  type ShowPlan,
} from "../../director";
import { createFakePort } from "../../director/fake-port";
import {
  createCharivoGameSource,
  type GameFeedEvent,
} from "../../adapters/charivo-game-source";
import type { MatchSeat } from "../../game/match";
import { createMinesweeperGame } from "../../game/minesweeper/game";
import { createOutbox, DEFAULT_OUTBOX_TIMING } from "../../game/outbox";
import type { PlayStyle } from "../../game/play-style";
import { certainMove, createRulePlayer } from "../../game/player";
import { parseGameFrame, type GameNotifyMessage } from "../../game/protocol";
import { GATED_TTL_MS, guessIntent, SPOKEN_TTL_MS } from "../../game/salience";
import { HARU_PLAY_STYLE } from "./character";
import {
  frameAfter,
  frameBefore,
  LONGEST_LINE_MS,
  routineLinesEndingAt,
  runGame,
  SHOW,
  stubs,
  type Fate,
  type Run,
} from "./floor-gating.harness";
import { createLineReports } from "./line-reports";
import { SHOW_DIRECTOR_CONFIG } from "./show-plan";

const PLAN: ShowPlan = {
  segments: [
    { kind: "opening", title: "Hello", cue: "Open.", durationMs: 30_000 },
    {
      kind: "topic",
      title: "Playing Minesweeper",
      cue: "Play.",
      durationMs: 3_600_000,
    },
    { kind: "ending", title: "Bye", cue: "Say goodbye." },
  ],
};
const TOPIC_STARTS_AT = 30_000;

// Intermediate boards as the rule player plays them in Haru's style, chosen so
// the run reaches every moment the coupling has; see the fixture test.
const SEEDS = [3, 9];

const { moveCadenceMs, cascadePauseMs, lineStartMs } = DEFAULT_OUTBOX_TIMING;

const ANNOUNCEMENT = /^You see no safe cell and will take /;
const END_LINE = /^That board is over: /;

type LineKind = "announcement" | "cascade" | "end" | "routine";

function lineKind(message: GameNotifyMessage): LineKind {
  if (message.ttlMs !== GATED_TTL_MS) return "routine";
  if (ANNOUNCEMENT.test(message.text)) return "announcement";
  if (END_LINE.test(message.text)) return "end";
  return "cascade";
}

/** The rule player, recording the instant each guess decision is requested. */
function recordingSeat(style: PlayStyle, requests: number[]): MatchSeat {
  const rule = createRulePlayer(style);
  return {
    player: {
      decide(obs, options) {
        // The same test match.ts uses to tell a guess turn from a certain
        // move; a change there must be made here too.
        if (certainMove(obs.analysis, obs.view, style) === null) {
          requests.push(Date.now());
        }
        return rule.decide(obs, options);
      },
    },
    usage: () => ({ llmCalls: 0, tokens: 0 }),
  };
}

function playBoards(seeds: readonly number[]) {
  return runGame(seeds, {
    plan: PLAN,
    segment: 1,
    games: (requests) => [
      createMinesweeperGame({
        createSeat: (style) => recordingSeat(style, requests),
      }),
    ],
    start: { text: "start board intermediate", data: HARU_PLAY_STYLE },
    ends: (view) =>
      view.type === "board" &&
      (view.status === "won" || view.status === "lost"),
    lineKind,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("floor-gated play against the show's Director", () => {
  it("keeps the outbox's margins over the Director's pacing", () => {
    const t = DEFAULT_OUTBOX_TIMING;
    const c = SHOW_DIRECTOR_CONFIG;
    expect(t.spokenGapMs).toBeGreaterThan(c.agentCooldownMs);
    expect(SPOKEN_TTL_MS).toBeGreaterThanOrEqual(20_000);
    expect(SPOKEN_TTL_MS).toBeGreaterThan(c.minLineIntervalMs);
    expect(SPOKEN_TTL_MS).toBeGreaterThan(c.failedLineBackoffMs);
    expect(t.guessHoldMaxMs).toBeLessThanOrEqual(3_000);
    // A gated line that has not started by its expiry never will, so the game
    // stops waiting well after the show could still start it.
    expect(t.lineStartMs - GATED_TTL_MS).toBeGreaterThanOrEqual(2_000);
    expect(GATED_TTL_MS).toBeGreaterThan(c.minLineIntervalMs);
    expect(t.lineSpeakMs).toBeGreaterThan(LONGEST_LINE_MS);
    expect(t.lineStartMs).toBeLessThanOrEqual(12_000);
  });

  describe("on seeded boards played by the real game", () => {
    let run: Run<LineKind>;
    let fates: Fate<LineKind>[];

    beforeEach(async () => {
      run = playBoards(SEEDS);
      await run.play();
      fates = run.fates();
    }, 60_000);

    it("stays inside the topic segment", () => {
      const boards = run.sent.filter((record) => "view" in record);
      expect(boards[0].at - run.showStartedAt).toBe(TOPIC_STARTS_AT);
      expect(
        run.log.flatMap((entry) =>
          entry.kind === "segment" ? [entry.index] : [],
        ),
      ).toEqual([0, 1]);
    });

    it("reaches every moment the coupling has", () => {
      const boards = run.sent.flatMap((r) => ("view" in r ? [r.view] : []));
      expect(
        boards.some((b) => b.status === "lost"),
        "a boom",
      ).toBe(true);
      expect(
        boards.some((b) => b.status === "won"),
        "a win",
      ).toBe(true);

      // An announcement spoken to its end before its click.
      expect(
        fates.some((fate) => {
          const reveal = frameAfter(run, fate.sentIndex);
          return (
            fate.kind === "announcement" &&
            fate.end?.result.status === "completed" &&
            reveal !== null &&
            reveal.at >= fate.end.at
          );
        }),
        "an announcement spoken to its end before its click",
      ).toBe(true);

      // A big cascade whose line held the next move.
      expect(
        fates.some((fate) => {
          const next = frameAfter(run, fate.sentIndex);
          return (
            fate.kind === "cascade" &&
            fate.end !== null &&
            next !== null &&
            next.at >= fate.end.at + moveCadenceMs + cascadePauseMs
          );
        }),
        "a big cascade whose line held the next move",
      ).toBe(true);

      // A guess turn held for a routine game line: requested the instant that
      // line ended, later than the cadence after the previous board frame.
      expect(
        run.requests.some((at) => {
          const previous = frameBefore(run, at);
          return (
            routineLinesEndingAt(fates, at).length > 0 &&
            previous !== null &&
            at > previous.at + moveCadenceMs
          );
        }),
        "a guess turn held for a routine game line",
      ).toBe(true);
    });

    it("never starts a gated line after the frame it gates, and lands that frame after the line", () => {
      const gated = fates.filter((fate) => fate.kind !== "routine");
      expect(gated.length).toBeGreaterThan(0);
      for (const fate of gated) {
        // The reveal, the next move's board frame, or the next board's first
        // frame; the last board's end line gates nothing.
        const frame = frameAfter(run, fate.sentIndex);
        if (frame === null) {
          expect(fate.kind).toBe("end");
          continue;
        }
        if (fate.start === null) continue;
        expect(fate.start.at, fate.message.text).toBeLessThanOrEqual(frame.at);
        expect(fate.end, fate.message.text).not.toBeNull();
        expect(frame.at, fate.message.text).toBeGreaterThanOrEqual(
          fate.end!.at,
        );
      }
    });

    it("begins no guess while a game line she started earlier is being spoken", () => {
      expect(run.requests.length).toBeGreaterThan(0);
      const routine = fates.filter(
        (fate) => fate.kind === "routine" && fate.start !== null,
      );
      for (const at of run.requests) {
        for (const fate of routine) {
          if (fate.start!.at >= at) continue;
          expect(fate.end, fate.message.text).not.toBeNull();
          expect(fate.end!.at, fate.message.text).toBeLessThanOrEqual(at);
        }
        // The hold ended because she finished the line, not because it was
        // cut or ran into the lineSpeakMs bound.
        for (const fate of routineLinesEndingAt(fates, at)) {
          expect(fate.end!.result.status, fate.message.text).toBe("completed");
        }
      }
    });

    it("has no game line refused or expired", () => {
      // Neither by the Director, for any reason (source-cooldown and expired
      // included), nor by the game source on arrival.
      expect(run.ignoredReasons()).toEqual([]);
      expect(run.reports.filter((r) => r.kind !== "reflex")).toEqual([]);
    });
  });

  describe("a gated line at its expiry", () => {
    function setup(chatMs: number) {
      const feed = new Set<(event: GameFeedEvent) => void>();
      const log: DirectorLogEntry[] = [];
      const lines = createLineReports({
        line: (id, state) => outbox.line(id, state, SHOW),
        show: () => {},
      });
      const outbox = createOutbox({
        send(raw) {
          const parsed = parseGameFrame(raw);
          if (!parsed.success || !("message" in parsed)) return;
          for (const listener of feed) {
            listener({ kind: "message", message: parsed.message });
          }
        },
        now: () => Date.now(),
        newId: () => "g1",
        listener: () => SHOW,
      });
      const { brain, body } = stubs();
      const game = createCharivoGameSource({
        feed: {
          subscribe(listener) {
            feed.add(listener);
            return () => feed.delete(listener);
          },
        },
        brain,
        body,
        report: () => {},
        onEvent: lines.track,
      });
      const chat = createPushSource();
      // The chat line first, then the gated line, which speaks for 5 s.
      const durations = [chatMs, 5_000];
      const director = createDirector({
        port: createFakePort({ durationMs: (i) => durations[i] ?? 1_000 }),
        plan: { segments: [] },
        config: SHOW_DIRECTOR_CONFIG,
        sources: [chat, game],
      });
      director.subscribe((snapshot, entries) => {
        log.push(...entries);
        lines.onDirector(snapshot, entries);
      });
      director.start();

      chat.push({ kind: "chat", viewer: "ana", text: "Hi Haru" });
      const sentAt = Date.now();
      const id = outbox.offer([
        guessIntent(
          { col: 3, row: 3 },
          { kind: "guess", risk: 0.5, by: "rule", reason: "", exact: true },
        ),
      ]);
      let settledAt: number | null = null;
      void outbox
        .settled(id, new AbortController().signal)
        .then(() => (settledAt = Date.now()));
      const isGated = (entry: DirectorLogEntry) =>
        "line" in entry &&
        entry.line.input.kind === "event" &&
        entry.line.input.source === "game";
      return {
        sentAt,
        settledAt: () => settledAt,
        gatedEntries: () => log.filter(isGated),
        director,
        outbox,
      };
    }

    it("starts when the floor frees exactly at its expiry, and its start extends the wait", async () => {
      const stage = setup(GATED_TTL_MS);
      await vi.advanceTimersByTimeAsync(GATED_TTL_MS);
      expect(stage.gatedEntries().map((e) => [e.kind, e.at])).toEqual([
        ["line-start", stage.sentAt + GATED_TTL_MS],
      ]);
      // Past the bound on a start, the wait now runs to the line's end.
      await vi.advanceTimersByTimeAsync(lineStartMs - GATED_TTL_MS);
      expect(stage.settledAt()).toBeNull();
      await vi.advanceTimersByTimeAsync(GATED_TTL_MS + 5_000 - lineStartMs);
      expect(stage.settledAt()).toBe(stage.sentAt + GATED_TTL_MS + 5_000);
      await stage.director.stop();
      stage.outbox.close();
    });

    it("is dropped stale when the floor frees 1 ms after its expiry, and the wait ends then", async () => {
      const stage = setup(GATED_TTL_MS + 1);
      await vi.advanceTimersByTimeAsync(GATED_TTL_MS + 1);
      expect(
        stage
          .gatedEntries()
          .map((e) => [
            e.kind,
            e.at,
            e.kind === "line-dropped" ? e.reason : null,
          ]),
      ).toEqual([["line-dropped", stage.sentAt + GATED_TTL_MS + 1, "stale"]]);
      expect(stage.settledAt()).toBe(stage.sentAt + GATED_TTL_MS + 1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(
        stage.gatedEntries().filter((e) => e.kind === "line-start"),
      ).toEqual([]);
      await stage.director.stop();
      stage.outbox.close();
    });
  });
});
