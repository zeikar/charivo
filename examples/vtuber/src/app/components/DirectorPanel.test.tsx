// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GameLink } from "../hooks/useGameLink";
import { defaultGameSettings } from "../lib/games";
import { GameSection } from "./DirectorPanel";

const actGlobal = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

function stubGame(
  game: "minesweeper" | "high-low",
  start: () => void,
): GameLink {
  return {
    status: "connected",
    task: {
      agentName: "Games",
      task: null,
      pending: false,
      canStart: true,
      canCancel: false,
      notice: null,
    },
    activity: [],
    game,
    settings: defaultGameSettings(),
    setGame: () => {},
    setSettings: () => {},
    start,
    cancelTask: () => {},
  } as unknown as GameLink;
}

let root: Root | null = null;
let container: HTMLElement;

function render(
  game: "minesweeper" | "high-low",
  autoplay: boolean,
  start: () => void,
) {
  act(() =>
    root!.render(
      <GameSection
        game={stubGame(game, start)}
        gameLock={null}
        autoplay={autoplay}
      />,
    ),
  );
}

const startButton = () =>
  [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("Start"),
  )!;

beforeEach(() => {
  actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root!.unmount());
  container.remove();
});

describe("the Start button", () => {
  it.each(["minesweeper", "high-low"] as const)(
    "starts %s by hand outside a show's game segment",
    (game) => {
      const start = vi.fn();
      render(game, false, start);
      expect(startButton().getAttribute("aria-disabled")).toBe("false");
      act(() => startButton().click());
      expect(start).toHaveBeenCalledTimes(1);
    },
  );

  it("is off for high-low while autoplay controls play, and says why", () => {
    const start = vi.fn();
    render("high-low", true, start);
    const button = startButton();
    expect(button.getAttribute("aria-disabled")).toBe("true");
    act(() => button.click());
    expect(start).not.toHaveBeenCalled();
    const hint = document.getElementById(
      button.getAttribute("aria-describedby") ?? "none",
    );
    expect(hint?.textContent).toMatch(/automatically/);
  });

  it("stays on for minesweeper while autoplay controls play, as before", () => {
    const start = vi.fn();
    render("minesweeper", true, start);
    const button = startButton();
    expect(button.getAttribute("aria-disabled")).toBe("false");
    expect(button.getAttribute("aria-describedby")).toBeNull();
    act(() => button.click());
    expect(start).toHaveBeenCalledTimes(1);
  });
});
