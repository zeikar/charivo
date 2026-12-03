import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMlxAudioTTSProvider } from "@charivo/tts/mlx-audio";

const fetchMock = vi.fn<typeof fetch>();

const answer = (type: string | null, body: BodyInit | null = "bytes") =>
  new Response(body, { headers: type ? { "content-type": type } : {} });

/** A fetch that answers nothing until its signal aborts it. */
const hang: typeof fetch = (_, init) =>
  new Promise((_resolve, reject) => {
    const { signal } = init!;
    signal!.addEventListener("abort", () => reject(signal!.reason));
  });

const url = () => fetchMock.mock.calls[0]![0];
const sent = () => JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => answer("audio/pcm"));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("MlxAudioTTSProvider", () => {
  it("streams PCM with the defaults", async () => {
    const { body, format } =
      await createMlxAudioTTSProvider().generateSpeechStream("Hello!");

    expect(await new Response(body).text()).toBe("bytes");
    expect(format).toEqual({
      encoding: "pcm-s16le",
      sampleRate: 24_000,
      channels: 1,
    });
    expect(url()).toBe("http://127.0.0.1:8000/v1/audio/speech");
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    expect(sent()).toEqual({
      model: "mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit",
      input: "Hello!",
      voice: "serena",
      lang_code: "auto",
      max_tokens: 155,
      response_format: "pcm",
      stream: true,
      streaming_interval: 0.32,
    });
  });

  it("answers the whole line as WAV when not streaming", async () => {
    fetchMock.mockImplementation(async () => answer("audio/wav"));
    const audio = await createMlxAudioTTSProvider().generateSpeech("Hi");

    expect(new TextDecoder().decode(audio)).toBe("bytes");
    expect(sent()).toMatchObject({ response_format: "wav" });
    expect(sent()).not.toHaveProperty("stream");
  });

  it("uses the configured server, model, voice and language", async () => {
    const provider = createMlxAudioTTSProvider({
      baseUrl: "http://127.0.0.1:9000/",
      defaultModel: "model-a",
      defaultVoice: "vivian",
      language: "korean",
    });
    await provider.generateSpeechStream("Hi");

    expect(url()).toBe("http://127.0.0.1:9000/v1/audio/speech");
    expect(sent()).toMatchObject({
      model: "model-a",
      voice: "vivian",
      lang_code: "korean",
    });
  });

  it("applies setVoice and setModel, and lets a line's voice win", async () => {
    const provider = createMlxAudioTTSProvider();
    provider.setVoice("ryan");
    provider.setModel("model-b");
    await provider.generateSpeechStream("Hi");
    expect(sent()).toMatchObject({ voice: "ryan", model: "model-b" });

    fetchMock.mockClear();
    await provider.generateSpeechStream("Hi", { voice: "sohee" });
    expect(sent()).toMatchObject({ voice: "sohee" });
  });

  it("sends instructions as the style and drops rate and pitch", async () => {
    await createMlxAudioTTSProvider().generateSpeechStream("Hi", {
      instructions: "Soft and slow.",
      rate: 2,
      pitch: 2,
    });

    expect(sent()).toMatchObject({ instruct: "Soft and slow." });
    expect(sent()).not.toHaveProperty("speed");
    expect(sent()).not.toHaveProperty("pitch");
  });

  it("bounds the audio by the length of the text", async () => {
    await createMlxAudioTTSProvider().generateSpeechStream("a".repeat(100));
    expect(sent().max_tokens).toBe(625);
  });

  it("refuses a blank text without a request", async () => {
    await expect(
      createMlxAudioTTSProvider().generateSpeechStream(" \n"),
    ).rejects.toMatchObject({ code: "CHARIVO_PROVIDER_ERROR" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports the server's own error text", async () => {
    fetchMock.mockImplementation(
      async () => new Response('{"detail":"no model"}', { status: 500 }),
    );
    await expect(
      createMlxAudioTTSProvider().generateSpeechStream("Hi"),
    ).rejects.toMatchObject({
      code: "CHARIVO_PROVIDER_ERROR",
      message: expect.stringContaining("no model"),
    });
  });

  it("maps an unreachable server to a provider error", async () => {
    const cause = new TypeError("fetch failed");
    fetchMock.mockRejectedValue(cause);
    await expect(
      createMlxAudioTTSProvider().generateSpeechStream("Hi"),
    ).rejects.toMatchObject({ code: "CHARIVO_PROVIDER_ERROR", cause });
  });

  it.each([
    ["text/html", "text/html"],
    ["no content type", null],
    ["the other format", "audio/wav"],
  ])("refuses an answer labelled %s and cancels it", async (_, type) => {
    const cancel = vi.fn();
    fetchMock.mockImplementation(async () =>
      answer(type, new ReadableStream({ cancel })),
    );
    await expect(
      createMlxAudioTTSProvider().generateSpeechStream("Hi"),
    ).rejects.toMatchObject({ code: "CHARIVO_PROVIDER_ERROR" });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("times out a server that answers no headers", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(hang);
    const request = createMlxAudioTTSProvider({
      timeoutMs: 5_000,
    }).generateSpeechStream("Hi");
    const expectation = expect(request).rejects.toMatchObject({
      code: "CHARIVO_TIMEOUT_ERROR",
      message: "mlx-audio TTS request timed out after 5000ms",
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await expectation;
  });

  it("times out a buffered answer that stalls in its body", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (_, init) => {
      const { signal } = init!;
      const body = new ReadableStream({
        start(controller) {
          signal!.addEventListener("abort", () =>
            controller.error(signal!.reason),
          );
        },
      });
      return answer("audio/wav", body);
    });
    const request = createMlxAudioTTSProvider({
      timeoutMs: 5_000,
    }).generateSpeech("Hi");
    const expectation = expect(request).rejects.toMatchObject({
      code: "CHARIVO_TIMEOUT_ERROR",
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await expectation;
  });

  it("never times out a stream that has started", async () => {
    vi.useFakeTimers();
    await createMlxAudioTTSProvider({ timeoutMs: 5_000 }).generateSpeechStream(
      "Hi",
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock.mock.calls[0]![1]!.signal!.aborted).toBe(false);
  });

  it("rejects with the caller's own reason when aborted before the headers", async () => {
    fetchMock.mockImplementation(hang);
    const caller = new AbortController();
    const reason = new Error("barge-in");
    const request = createMlxAudioTTSProvider().generateSpeechStream(
      "Hi",
      undefined,
      caller.signal,
    );
    caller.abort(reason);
    await expect(request).rejects.toBe(reason);
  });

  it("keeps the caller's signal on a stream that has started", async () => {
    const caller = new AbortController();
    await createMlxAudioTTSProvider().generateSpeechStream(
      "Hi",
      undefined,
      caller.signal,
    );
    const { signal } = fetchMock.mock.calls[0]![1]!;
    expect(signal!.aborted).toBe(false);
    caller.abort();
    expect(signal!.aborted).toBe(true);
  });

  it("reports a stream that breaks as a provider error", async () => {
    const cause = new TypeError("terminated");
    fetchMock.mockImplementation(async () =>
      answer(
        "audio/pcm",
        new ReadableStream({ start: (controller) => controller.error(cause) }),
      ),
    );
    const { body } =
      await createMlxAudioTTSProvider().generateSpeechStream("Hi");
    await expect(body.getReader().read()).rejects.toMatchObject({
      code: "CHARIVO_PROVIDER_ERROR",
      cause,
    });
  });

  it("breaks the stream with the caller's own reason when aborted", async () => {
    fetchMock.mockImplementation(async (_, init) => {
      const { signal } = init!;
      return answer(
        "audio/pcm",
        new ReadableStream({
          start: (controller) =>
            signal!.addEventListener("abort", () =>
              controller.error(signal!.reason),
            ),
        }),
      );
    });
    const caller = new AbortController();
    const reason = new Error("barge-in");
    const { body } = await createMlxAudioTTSProvider().generateSpeechStream(
      "Hi",
      undefined,
      caller.signal,
    );
    const read = body.getReader().read();
    caller.abort(reason);
    await expect(read).rejects.toBe(reason);
  });

  it("cancels the synthesis with the returned body", async () => {
    const cancel = vi.fn();
    fetchMock.mockImplementation(async () =>
      answer("audio/pcm", new ReadableStream({ cancel })),
    );
    const { body } =
      await createMlxAudioTTSProvider().generateSpeechStream("Hi");
    await body.cancel();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
