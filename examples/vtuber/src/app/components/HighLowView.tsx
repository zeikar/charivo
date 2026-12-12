import type { CSSProperties } from "react";

import { cardWords } from "../../game/high-low/deck";
import {
  HILO_BASE_POINTS,
  HILO_MAX_POINTS,
  type GameHiLoFrame,
} from "../../game/protocol";
import styles from "./HighLowView.module.css";

type Frame = GameHiLoFrame;
type Side = "higher" | "lower";

export const HILO_STATUS_LABELS: Record<Frame["status"], string> = {
  playing: "Playing",
  over: "Deck over",
  canceled: "Canceled",
};

const STATUS_TONES: Record<Frame["status"], string> = {
  playing: "text-gray-900",
  over: "text-gray-900",
  canceled: "text-gray-500",
};

/** Of the turned trail, only this many latest fit the row. */
const TRAIL_SHOWN = 6;
/** The ladder's settled rungs: the current one and those below it. */
const LADDER_SHOWN = 4;

/** Only a turn frame of a deck in play is still to be decided. */
function isLive(frame: Frame): boolean {
  return frame.status === "playing" && frame.outcome === undefined;
}

/** A call that has been turned: `card` is what it was called against. */
function isReveal(frame: Frame): boolean {
  return frame.outcome !== undefined && frame.outcome !== "banked";
}

/** A reveal frame's `calls` still counts the call it made. */
export function describeCallsLeft(frame: Frame): string {
  const calls = isReveal(frame) ? frame.calls - 1 : frame.calls;
  if (calls === 0) return "no calls left";
  return calls === 1 ? "1 call left" : `${calls} calls left`;
}

const count = (n: number) => n.toLocaleString("en-US");
const pts = (n: number) => `${count(n)} pts`;
// Past a thousandfold the points say it exactly; the multiplier only has to
// fit its rung.
const multiplier = (points: number) => {
  const times = points / HILO_BASE_POINTS;
  return `×${times.toLocaleString(
    "en-US",
    times < 1_000
      ? { minimumFractionDigits: 1, maximumFractionDigits: 2 }
      : { notation: "compact", maximumFractionDigits: 1 },
  )}`;
};
/** The run's points: its last rung, or the stake it started on. */
const runPoints = (frame: Frame) => frame.rungs.at(-1) ?? HILO_BASE_POINTS;

const CALL_ARROWS: Record<Side, string> = { higher: "▲", lower: "▼" };
const CALL_WORDS: Record<Side, string> = { higher: "Higher", lower: "Lower" };

function callLine(frame: Frame): string {
  const points = runPoints(frame);
  const won = frame.rungs.length > 0;
  const called = `Called ${frame.pending}`;
  switch (frame.outcome) {
    case "banked":
      return `Cashed out: ${pts(points)} banked`;
    case "correct":
      return `${called}: right, now ${pts(points)}`;
    case "push":
      return `${called}: push, ${won ? `still ${pts(points)}` : "nothing won yet"}`;
    case "bust":
      return `${called}: bust, ${won ? `${pts(points)} lost` : "nothing lost"}`;
  }
  if (frame.status === "canceled") return "Deck canceled";
  if (frame.pending) return called;
  if (frame.status === "over" || frame.calls === 0) return "Deck over";
  return won ? "Higher, lower, or cash out?" : "Higher or lower?";
}

const SUIT_PATHS: Record<string, string> = {
  S: "M8 1.5C8 1.5 1.8 6.2 1.8 9.4c0 1.8 1.4 3 3 3 1.2 0 2.2-.6 2.6-1.5-.1 1.4-.7 2.7-1.8 3.6h4.8c-1.1-.9-1.7-2.2-1.8-3.6.4.9 1.4 1.5 2.6 1.5 1.6 0 3-1.2 3-3C14.2 6.2 8 1.5 8 1.5Z",
  H: "M8 14S1.5 9.6 1.5 5.6C1.5 3.5 3.1 2 5 2c1.4 0 2.5.8 3 2 .5-1.2 1.6-2 3-2 1.9 0 3.5 1.5 3.5 3.6C14.5 9.6 8 14 8 14Z",
  D: "M8 1.5 13.2 8 8 14.5 2.8 8Z",
  C: "M8 1.6a3 3 0 0 1 2.6 4.5A3 3 0 1 1 8.7 11c.1 1.4.7 2.6 1.9 3.5H5.4c1.2-.9 1.8-2.1 1.9-3.5a3 3 0 1 1-1.9-4.9A3 3 0 0 1 8 1.6Z",
};

function Suit({ suit, className }: { suit: string; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={className}>
      <path d={SUIT_PATHS[suit]} fill="currentColor" />
    </svg>
  );
}

// The suit's mark tells red from black as well as its colour does.
const isRed = (card: string) => card[1] === "H" || card[1] === "D";
const rankShown = (card: string) => (card[0] === "T" ? "10" : card[0]);

/** A card face: its rank and one suit mark, named in words. */
function Card({ card }: { card: string }) {
  return (
    <div
      role="img"
      aria-label={cardWords(card)}
      className={`${styles.card} ${styles.face} ${isRed(card) ? styles.red : ""}`}
    >
      <span aria-hidden className={styles.rank}>
        {rankShown(card)}
      </span>
      <Suit suit={card[1]} className={styles.cornerSuit} />
      <Suit suit={card[1]} className={styles.bigSuit} />
    </div>
  );
}

const OUTCOME_MARKS = { correct: "✓", push: "=", bust: "✗" } as const;
const OUTCOME_WORDS = { correct: "Right", push: "Push", bust: "Bust" } as const;

/** The card the call is on: face down until it turns. */
function NextCard({ frame }: { frame: Frame }) {
  if (isReveal(frame) && frame.drawn !== undefined) {
    const outcome = frame.outcome as keyof typeof OUTCOME_WORDS;
    return (
      <div data-cell="next" className={styles.slot}>
        <Card card={frame.drawn} />
        <span className={styles.stamp} data-outcome={outcome}>
          <span aria-hidden className={styles.stampMark}>
            {OUTCOME_MARKS[outcome]}
          </span>
          {OUTCOME_WORDS[outcome]}
        </span>
      </div>
    );
  }
  const call = frame.outcome === undefined ? frame.pending : undefined;
  return (
    <div
      data-cell="next"
      className={`${styles.card} ${styles.back} ${call ? styles.called : ""}`}
    >
      {call ? (
        <>
          <span aria-hidden className={styles.callArrow}>
            {CALL_ARROWS[call]}
          </span>
          <span className={styles.call}>{CALL_WORDS[call]}?</span>
        </>
      ) : frame.outcome === "banked" ? (
        <span className={styles.backNote}>Cashed out</span>
      ) : frame.calls === 0 ? (
        <span className={styles.backNote}>No calls left</span>
      ) : (
        <>
          <span aria-hidden className={styles.backMark}>
            ?
          </span>
          <span className="sr-only">Next card, face down</span>
        </>
      )}
    </div>
  );
}

function Strip({ frame }: { frame: Frame }) {
  const points = runPoints(frame);
  const cashOut = isLive(frame) && frame.rungs.length > 0;
  const lost = frame.outcome === "bust" && frame.rungs.length > 0;
  const value = `${multiplier(points)} = ${pts(points)}`;
  return (
    <dl className={styles.strip}>
      <div>
        <dt>Streak</dt>
        <dd>{frame.rungs.length}</dd>
      </div>
      <div>
        <dt className="sr-only">Run points</dt>
        <dd>
          {lost ? (
            <>
              <s className={styles.lostPoints}>{value}</s>{" "}
              <span className={styles.lostWord}>lost</span>
            </>
          ) : (
            value
          )}
          {points === HILO_MAX_POINTS && (
            <span className={styles.max}> (max)</span>
          )}
        </dd>
      </div>
      <div className={styles.cashOut}>
        <dt>Cash out</dt>
        {cashOut ? (
          <dd>{pts(points)}</dd>
        ) : (
          <dd className={styles.off}>{isLive(frame) ? "not yet" : "none"}</dd>
        )}
      </div>
      <div>
        <dt>Banked</dt>
        <dd>{count(frame.banked)}</dd>
      </div>
    </dl>
  );
}

/** Whole percentages of `parts` that add up to 100 (largest remainders). */
function percentages(parts: number[]): number[] {
  const total = parts.reduce((sum, part) => sum + part, 0);
  const exact = parts.map((part) => (part * 100) / total);
  const shares = exact.map(Math.floor);
  let short = 100 - shares.reduce((sum, share) => sum + share, 0);
  const byRemainder = exact
    .map((value, i) => ({ i, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest);
  for (const { i } of byRemainder) {
    if (short <= 0) break;
    shares[i] += 1;
    short -= 1;
  }
  return shares;
}

// Always drawn, so a settled frame keeps the table's height.
function oddsCaption(frame: Frame): string {
  if (isReveal(frame)) return "Odds the call faced";
  if (frame.outcome === "banked") return "Odds at the cash-out";
  return "Odds on the next card";
}

function Odds({ frame }: { frame: Frame }) {
  const caption = oddsCaption(frame);
  const push = frame.left - frame.higher - frame.lower;
  // Pushes sit between the sides: higher on the left, lower on the right.
  const sides = [
    {
      key: "higher",
      word: "Higher",
      mark: CALL_ARROWS.higher,
      cards: frame.higher,
    },
    { key: "push", word: "Push", mark: "=", cards: push },
    {
      key: "lower",
      word: "Lower",
      mark: CALL_ARROWS.lower,
      cards: frame.lower,
    },
  ];
  const shares = frame.left > 0 ? percentages(sides.map((s) => s.cards)) : [];
  return (
    // A figure is named by its caption with no id, which two tables on one
    // page (the operator's under the broadcast's) would duplicate.
    <figure className={styles.odds}>
      <figcaption className={styles.oddsCaption}>{caption}</figcaption>
      {frame.left === 0 ? (
        <p className={styles.oddsCaption}>No cards left to call</p>
      ) : (
        <>
          <div aria-hidden className={styles.bar}>
            {sides.map((side) => (
              <span
                key={side.key}
                data-side={side.key}
                style={{ flexGrow: side.cards }}
              />
            ))}
          </div>
          <ul className={styles.oddsLabels}>
            {sides.map((side, i) => (
              <li key={side.key}>
                <span
                  className={styles.side}
                  data-side={side.key}
                  data-called={frame.pending === side.key ? "" : undefined}
                >
                  <span aria-hidden className={styles.sideMark}>
                    {side.mark}
                  </span>
                  {side.word} {shares[i]}%
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </figure>
  );
}

function NextRung({ side, points }: { side: Side; points: number }) {
  return (
    <li className={`${styles.rung} ${styles.next}`}>
      <span className={styles.rungMult}>
        <span aria-hidden className={styles.sideMark}>
          {CALL_ARROWS[side]}
        </span>
        <span className="sr-only">If {side}: </span>
        {points > 0 ? multiplier(points) : "no card"}
      </span>
      {points > 0 && <span className={styles.rungPts}>{count(points)}</span>}
    </li>
  );
}

/**
 * The run's last rungs, newest on top, with the current one marked; on a live
 * turn, what the call to come would make sits above it.
 */
function Ladder({ frame }: { frame: Frame }) {
  const settled = [HILO_BASE_POINTS, ...frame.rungs]
    .slice(-LADDER_SHOWN)
    .reverse();
  const next: Side[] =
    !isLive(frame) || frame.calls === 0
      ? []
      : frame.pending
        ? [frame.pending]
        : ["higher", "lower"];
  // A bust before any right call settled nothing: the base rung is not struck
  // out, matching the "nothing lost" line.
  const tag =
    frame.outcome === "bust"
      ? frame.rungs.length > 0
        ? "lost"
        : "bust"
      : frame.outcome === "banked"
        ? "banked"
        : "now";
  return (
    <ul aria-label="Run ladder" className={styles.ladder}>
      {next.map((side) => (
        <NextRung
          key={side}
          side={side}
          points={side === "higher" ? frame.ifHigher : frame.ifLower}
        />
      ))}
      {settled.map((points, i) => (
        <li
          key={settled.length - i}
          className={`${styles.rung} ${i === 0 ? styles.current : ""}`}
          data-tag={i === 0 ? tag : undefined}
        >
          {i === 0 && <span className={styles.tag}>{tag}</span>}
          <span className={styles.rungMult}>{multiplier(points)}</span>
          <span className={styles.rungPts}>{count(points)}</span>
        </li>
      ))}
    </ul>
  );
}

function Trail({ trail }: { trail: string[] }) {
  const shown = trail.slice(-TRAIL_SHOWN);
  const earlier = trail.length - shown.length;
  return (
    <div className={styles.trail}>
      <span className={styles.trailLabel}>Earlier cards</span>
      {trail.length === 0 ? (
        <span className={styles.trailNote}>none yet this run</span>
      ) : (
        <ol className={styles.chips}>
          {earlier > 0 && (
            <li className={styles.trailNote}>+{earlier} earlier</li>
          )}
          {shown.map((card, i) => (
            <li key={earlier + i}>
              <span
                role="img"
                aria-label={cardWords(card)}
                className={`${styles.chip} ${isRed(card) ? styles.red : ""}`}
              >
                <span aria-hidden>{rankShown(card)}</span>
                <Suit suit={card[1]} />
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * The deck as one frame shows it. Stateless; the caller sizes it with its
 * font size and sets the colour variables it reads (`OPERATOR_COLORS` lists
 * them).
 */
export function HighLowTable({
  frame,
  className = "",
  style,
}: {
  frame: Frame;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      role="group"
      aria-label="High-Low table"
      data-gaze="board"
      className={`${styles.table} ${className}`}
      style={style}
    >
      <Strip frame={frame} />
      <div className={styles.play}>
        <div>
          <div className={styles.pair}>
            <Card card={frame.card} />
            <NextCard frame={frame} />
          </div>
          <p className={styles.callLine} data-outcome={frame.outcome}>
            {callLine(frame)}
          </p>
        </div>
        <Ladder frame={frame} />
      </div>
      <Odds frame={frame} />
      <Trail trail={frame.trail} />
    </div>
  );
}

const OPERATOR_COLORS = {
  "--hl-text": "#111827",
  "--hl-muted": "#6b7280",
  "--hl-well": "#f3f4f6",
  "--hl-rule": "#d1d5db",
  "--hl-rung": "#ffffff",
  "--hl-accent": "#2563eb",
  "--hl-face": "#ffffff",
  "--hl-face-edge": "#d1d5db",
  "--hl-ink": "#111827",
  "--hl-red": "#dc2626",
  "--hl-back": "#312e81",
  "--hl-back-line": "rgb(255 255 255 / 0.14)",
  "--hl-call": "#ffffff",
  // Not `none`, which would void the ring it shares a box-shadow with.
  "--hl-glow": "0 0 #0000",
  "--hl-good": "#047857",
  "--hl-bad": "#dc2626",
  "--hl-higher": "#34d399",
  "--hl-lower": "#f472b6",
  "--hl-push": "#9ca3af",
  // The table is about 40em wide; it shrinks with the card below that.
  fontSize: "min(0.8rem, 2.45cqw)",
} as CSSProperties;

/** The operator's card around the table; stateless, like `BoardView`. */
export function HighLowView({ frame }: { frame: Frame }) {
  return (
    <section
      aria-label="High-Low deck"
      className="flex min-w-0 flex-col rounded-xl border border-gray-200 bg-white"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-gray-200 px-4 py-3">
        {/* Always mounted, so a change of status is announced. */}
        <p role="status" className="text-base font-semibold text-gray-900">
          Run {frame.run} · {describeCallsLeft(frame)} ·{" "}
          <span className={STATUS_TONES[frame.status]}>
            {HILO_STATUS_LABELS[frame.status]}
          </span>
        </p>
      </div>
      <div className="@container px-3 py-4 sm:px-4">
        <HighLowTable frame={frame} style={OPERATOR_COLORS} />
      </div>
    </section>
  );
}
