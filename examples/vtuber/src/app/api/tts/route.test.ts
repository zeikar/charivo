import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_REPLY_MAX_CHARS } from "../demo-limits";
import { POST } from "./route";

const upstream = vi.fn<typeof fetch>();
const pcm = (body: BodyInit) =>
  new Response(body, { headers: { "content-type": "audio/pcm" } });

function post(
  body: unknown,
  headers: Record<string, string> = { "content-type": "application/json" },
  signal?: AbortSignal,
) {
  return POST(
    new NextRequest("http://127.0.0.1:3002/api/tts", {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
      signal,
    }),
  );
}

const sent = () => JSON.parse(upstream.mock.calls[0]![1]!.body as string);

beforeEach(() => {
  upstream.mockReset();
  upstream.mockImplementation(async () => pcm("pcm-bytes"));
  vi.stubGlobal("fetch", upstream);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/tts", () => {
  it("streams the server's PCM under the label the remote player reads", async () => {
    const response = await post({
      text: " Hello! ",
      voice: "x",
      speed: 9,
      instructions: "Softly.",
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "audio/pcm; rate=24000; channels=1",
    );
    expect(await response.text()).toBe("pcm-bytes");
    expect(upstream.mock.calls[0]![0]).toBe(
      "http://127.0.0.1:8000/v1/audio/speech",
    );
    expect(sent()).toMatchObject({
      input: "Hello!",
      voice: "serena",
      instruct: "Softly.",
      lang_code: "english",
    });
  });

  it.each([
    ["empty", { text: "" }],
    ["blank", { text: " \n" }],
    ["missing", {}],
    ["not a string", { text: 5 }],
    ["too long", { text: "a".repeat(CHAT_REPLY_MAX_CHARS + 1) }],
    ["null", null],
    ["not JSON", "{"],
  ])(
    "refuses a text that is %s without calling the server",
    async (_, body) => {
      expect((await post(body)).status).toBe(400);
      expect(upstream).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["not a string", 5],
    ["too long", "a".repeat(301)],
  ])("refuses instructions that are %s", async (_, instructions) => {
    expect((await post({ text: "Hi", instructions })).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    [
      403,
      { "content-type": "application/json", origin: "https://evil.example" },
    ],
    [415, { "content-type": "text/plain" }],
  ])("refuses a caller with %i", async (status, headers) => {
    expect((await post({ text: "Hi" }, headers)).status).toBe(status);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    ["is down", () => Promise.reject(new TypeError("fetch failed"))],
    ["errors", async () => new Response("no", { status: 500 })],
    ["is another program", async () => new Response("<html>")],
  ])("answers 502 when the server %s", async (_, answer) => {
    upstream.mockImplementation(answer);
    expect((await post({ text: "Hi" })).status).toBe(502);
  });

  it("aborts the synthesis with the request", async () => {
    const controller = new AbortController();
    await post({ text: "Hi" }, undefined, controller.signal);
    const { signal } = upstream.mock.calls[0]![1]!;
    expect(signal!.aborted).toBe(false);
    controller.abort();
    expect(signal!.aborted).toBe(true);
  });

  it("cancels the synthesis when the response body is cancelled", async () => {
    const cancel = vi.fn();
    upstream.mockImplementation(async () =>
      pcm(new ReadableStream({ cancel })),
    );
    await (await post({ text: "Hi" })).body!.cancel();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
