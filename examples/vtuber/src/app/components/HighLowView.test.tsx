import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HILO_MAX_POINTS, type GameHiLoFrame } from "../../game/protocol";
import { HighLowTable, HighLowView } from "./HighLowView";

/** Run 3, two right calls in: the nine of clubs is up with 41 calls left. */
const TURN: GameHiLoFrame = {
  type: "hilo",
  rev: 12,
  status: "playing",
  run: 3,
  left: 41,
  calls: 41,
  card: "9C",
  higher: 20,
  lower: 18,
  ifHigher: 608,
  ifLower: 676,
  rungs: [150, 320],
  banked: 1_180,
  trail: ["5H", "2D", "8C", "JH"],
};

/** The nine of clubs called higher, and the four of hearts turned. */
const BUST: GameHiLoFrame = {
  ...TURN,
  rev: 13,
  pending: "higher",
  drawn: "4H",
  outcome: "bust",
};

function render(frame: GameHiLoFrame) {
  const html = renderToStaticMarkup(<HighLowView frame={frame} />);
  const status = /<p role="status"[^>]*>(.*?)<\/p>/.exec(html)?.[1] ?? "";
  const words = (markup: string) =>
    markup
      .replace(/<!-- -->/g, "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  return {
    html,
    status: words(status),
    text: words(html),
    labels: [...html.matchAll(/role="img" aria-label="([^"]*)"/g)].map(
      (match) => match[1],
    ),
    odds: [...words(html).matchAll(/(Higher|Push|Lower) (\d+)%/g)].map(
      (match) => [match[1], Number(match[2])] as const,
    ),
  };
}

const times = (haystack: string, needle: string) =>
  haystack.split(needle).length - 1;

/** What a frame must not show once nothing is left to play for. */
function expectNothingOffered(text: string) {
  expect(text).toContain("Cash out none");
  expect(text).not.toMatch(/Cash out [\d,]+ pts/);
  expect(text).not.toMatch(/If (higher|lower)/);
}

describe("HighLowView on a turn", () => {
  it("names the run, the calls left and the face-up card", () => {
    const { status, labels } = render(TURN);
    expect(status).toBe("Run 3 · 41 calls left · Playing");
    expect(labels[0]).toBe("nine of clubs");
  });

  it("puts the pending call on the next card in words and a shape", () => {
    expect(render(TURN).text).not.toMatch(/(Higher|Lower)\?/);
    const higher = render({ ...TURN, pending: "higher" });
    expect(higher.text).toContain("▲ Higher?");
    expect(higher.html).toMatch(/data-cell="next"[^>]*>.*Higher\?/);
    expect(render({ ...TURN, pending: "lower" }).text).toContain("▼ Lower?");
  });

  it("gives the three odds as whole percentages that add up to 100", () => {
    const { odds, text } = render(TURN);
    expect(odds).toEqual([
      ["Higher", 49],
      ["Push", 7],
      ["Lower", 44],
    ]);
    expect(text).not.toContain("Odds the call faced");
  });

  it("names the streak, the multiplier with its points, and the banked total", () => {
    const { text } = render(TURN);
    expect(text).toContain("Streak 2");
    expect(text).toContain("×3.2 = 320 pts");
    expect(text).toContain("Banked 1,180");
  });

  it("offers the cash-out with its value once the run has a right call", () => {
    expect(render(TURN).text).toContain("Cash out 320 pts");
    const fresh = render({ ...TURN, rungs: [], trail: [] });
    expect(fresh.text).toContain("Cash out not yet");
    expect(fresh.text).toContain("×1.0 = 100 pts");
    expect(fresh.text).toContain("Earlier cards none yet this run");
  });

  it("names the trail's cards, oldest first", () => {
    expect(render(TURN).labels.slice(1)).toEqual([
      "five of hearts",
      "two of diamonds",
      "eight of clubs",
      "jack of hearts",
    ]);
  });

  it("puts both calls' rungs above the current one, or the pending one alone", () => {
    const both = render(TURN).text;
    expect(both).toMatch(
      /▲ If higher: ×6.08 608 ▼ If lower: ×6.76 676 now ×3.2 320 ×1.5 150 ×1.0 100/,
    );
    const pending = render({ ...TURN, pending: "lower" }).text;
    expect(pending).toMatch(/▼ If lower: ×6.76 676 now ×3.2 320/);
    expect(pending).not.toContain("If higher");
  });

  it("marks the table and the next card for the gaze to find", () => {
    const html = renderToStaticMarkup(<HighLowTable frame={TURN} />);
    expect(times(html, 'data-gaze="board"')).toBe(1);
    expect(times(html, 'data-cell="next"')).toBe(1);
    expect(times(render(BUST).html, 'data-cell="next"')).toBe(1);
  });
});

describe("HighLowView on a settled frame", () => {
  it("tells a bust from its frame alone", () => {
    const { html, text, status, odds } = render(BUST);
    expect(times(html, "nine of clubs")).toBe(1);
    expect(times(html, "four of hearts")).toBe(1);
    expect(text).toContain("✗ Bust");
    expect(text).toContain("Called higher: bust, 320 pts lost");
    expect(text).toContain("Odds the call faced");
    expect(odds.map(([, share]) => share)).toEqual([49, 7, 44]);
    expect(status).toBe("Run 3 · 40 calls left · Playing");
    expect(text).toContain("lost ×3.2 320");
    expect(html).toContain('data-tag="lost"');
    expect(text).toContain("Streak 2 Run points ×3.2 = 320 pts lost");
    expect(html).toMatch(/<s [^>]*>×3.2 = 320 pts<\/s>/);
    expect(text).not.toMatch(/(Higher|Lower)\?/);
    expectNothingOffered(text);
  });

  it("marks nothing lost on a bust before any right call", () => {
    const { text, html } = render({ ...BUST, rungs: [] });
    expect(text).toContain("Called higher: bust, nothing lost");
    expect(text).toContain("×1.0 = 100 pts");
    expect(text).not.toContain("pts lost");
    // The base rung carries no lost tag, which strikes the rung out.
    expect(html).not.toContain('data-tag="lost"');
    expect(html).toContain('data-tag="bust"');
  });

  it("names the odds by their caption", () => {
    expect(render(BUST).html).toMatch(
      /<figure[^>]*><figcaption[^>]*>Odds the call faced<\/figcaption>/,
    );
  });

  it("tells a right call in words, with the call's odds", () => {
    const { text, status, labels } = render({
      ...TURN,
      pending: "lower",
      drawn: "3S",
      outcome: "correct",
      rungs: [150, 320, 676],
    });
    expect(labels.slice(0, 2)).toEqual(["nine of clubs", "three of spades"]);
    expect(text).toContain("✓ Right");
    expect(text).not.toContain("pts lost");
    expect(text).toContain("Called lower: right, now 676 pts");
    expect(text).toContain("Odds the call faced");
    expect(status).toBe("Run 3 · 40 calls left · Playing");
    expectNothingOffered(text);
  });

  it("tells a push in words, with the call's odds", () => {
    const { text, status, labels } = render({
      ...TURN,
      pending: "higher",
      drawn: "9H",
      outcome: "push",
    });
    expect(labels[1]).toBe("nine of hearts");
    expect(text).toContain("= Push Called higher: push, still 320 pts");
    expect(text).toContain("Odds the call faced");
    expect(status).toBe("Run 3 · 40 calls left · Playing");
    expectNothingOffered(text);
  });

  it("shows the points a cash-out banked", () => {
    const { text, status } = render({
      ...TURN,
      outcome: "banked",
      banked: 1_500,
    });
    expect(text).toContain("Cashed out: 320 pts banked");
    expect(text).toContain("Banked 1,500");
    expect(text).toContain("banked ×3.2 320");
    expect(status).toBe("Run 3 · 41 calls left · Playing");
    expectNothingOffered(text);
  });

  it("reads the deck's last reveal as no calls left", () => {
    const { text, status } = render({
      ...TURN,
      status: "over",
      left: 1,
      calls: 1,
      higher: 1,
      lower: 0,
      ifHigher: 320,
      ifLower: 0,
      pending: "higher",
      drawn: "KD",
      outcome: "correct",
      rungs: [150, 320, 320],
      banked: 1_500,
    });
    expect(status).toBe("Run 3 · no calls left · Deck over");
    expectNothingOffered(text);
  });

  it("reads a deck over with cards still unseen as no calls left", () => {
    const { text, status } = render({
      ...TURN,
      status: "over",
      calls: 1,
      pending: "higher",
      drawn: "KD",
      outcome: "correct",
      rungs: [150, 320, 320],
      banked: 1_500,
    });
    expect(status).toBe("Run 3 · no calls left · Deck over");
    expect(text).toContain("Deck over");
    expectNothingOffered(text);
  });

  it("offers nothing on a canceled deck", () => {
    const { text, status } = render({ ...TURN, status: "canceled" });
    expect(status).toBe("Run 3 · 41 calls left · Canceled");
    expect(text).toContain("Deck canceled");
    expectNothingOffered(text);
  });
});

describe("HighLowView at the edges", () => {
  it("names a side with no card left, at 0%", () => {
    const { odds, text } = render({
      ...TURN,
      card: "AS",
      higher: 0,
      lower: 38,
      ifHigher: 0,
      ifLower: 345,
    });
    expect(odds).toEqual([
      ["Higher", 0],
      ["Push", 7],
      ["Lower", 93],
    ]);
    expect(text).toContain("If higher: no card");
  });

  it("draws only the latest cards of a long trail", () => {
    const ranks = "23456789TJQKA";
    const trail = Array.from(
      { length: 51 },
      (_, i) => `${ranks[i % 13]}${"SHDC"[Math.floor(i / 13)]}`,
    );
    const { text, labels } = render({ ...TURN, left: 0, calls: 0, trail });
    expect(labels.slice(1)).toEqual([
      "eight of clubs",
      "nine of clubs",
      "ten of clubs",
      "jack of clubs",
      "queen of clubs",
      "king of clubs",
    ]);
    expect(text).toContain("+45 earlier");
  });

  it("names points at the cap", () => {
    const { text } = render({
      ...TURN,
      rungs: [HILO_MAX_POINTS],
      ifHigher: HILO_MAX_POINTS,
      ifLower: HILO_MAX_POINTS,
    });
    expect(text).toContain("×10M = 999,999,999 pts (max)");
    expect(text).toContain("Cash out 999,999,999 pts");
  });
});
