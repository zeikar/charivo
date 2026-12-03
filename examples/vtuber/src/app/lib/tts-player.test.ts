import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const remote = vi.hoisted(() => vi.fn(() => "remote"));
const web = vi.hoisted(() => vi.fn(() => "web"));
vi.mock("@charivo/tts/remote", () => ({ createRemoteTTSPlayer: remote }));
vi.mock("@charivo/tts/web", () => ({ createWebTTSPlayer: web }));

import { loadTTSPlayer, TRIAL_TIMEOUT_MS } from "./tts-player";

const trial = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", trial);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loadTTSPlayer", () => {
  it("streams from the local voice when a trial line comes back", async () => {
    trial.mockImplementation(async () => new Response("pcm"));
    await loadTTSPlayer(new AbortController().signal);
    expect(remote.mock.calls).toEqual([
      [{ apiEndpoint: "/api/tts", streaming: true }],
    ]);
    expect(web).not.toHaveBeenCalled();
    const [url, init] = trial.mock.calls[0]!;
    expect(url).toBe("/api/tts");
    expect(init).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"text":"Hi."}',
    });
    expect(init!.signal).toBeInstanceOf(AbortSignal);
  });

  it.each<[string, () => Promise<Response>]>([
    ["is refused", async () => new Response("{}", { status: 502 })],
    ["is empty", async () => new Response("")],
    ["times out", () => Promise.reject(new DOMException("", "TimeoutError"))],
    [
      "breaks off",
      async () =>
        new Response(
          new ReadableStream({
            start: (controller) => controller.error(new Error("broken")),
          }),
        ),
    ],
  ])("uses Web Speech when the trial line %s", async (_, answer) => {
    trial.mockImplementation(answer);
    await loadTTSPlayer(new AbortController().signal);
    expect(web).toHaveBeenCalledTimes(1);
    expect(remote).not.toHaveBeenCalled();
  });

  it("gives up with the page, without a warning, or after the timeout", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    trial.mockImplementation(
      (_url, init) =>
        new Promise((_, reject) =>
          init!.signal!.addEventListener("abort", () =>
            reject(init!.signal!.reason),
          ),
        ),
    );
    const page = new AbortController();
    const loading = loadTTSPlayer(page.signal);
    expect(timeout).toHaveBeenCalledWith(TRIAL_TIMEOUT_MS);
    page.abort();
    await loading;
    expect(remote).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
    // Covers the slowest cold load seen, 13 s.
    expect(TRIAL_TIMEOUT_MS).toBeGreaterThan(13_000);
  });
});
