import {
  CharivoProviderError,
  CharivoTimeoutError,
  toCharivoError,
  type TTSOptions,
  type TTSPcmStream,
  type TTSProvider,
} from "@charivo/core";

const DEFAULT_BASE_URL = "http://127.0.0.1:8000";
const DEFAULT_MODEL = "mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit";
const DEFAULT_VOICE = "serena";
const DEFAULT_LANGUAGE = "auto";
// The first request loads the model, measured at up to 16 s.
const DEFAULT_REQUEST_TIMEOUT_MS = 90_000;

// What Qwen3-TTS outputs. The server labels its PCM `audio/pcm` and names no
// rate, so a model with another output rate would play at the wrong pitch.
const PCM_FORMAT = {
  encoding: "pcm-s16le",
  sampleRate: 24_000,
  channels: 1,
} as const;
/** Seconds of audio per chunk; the server's default of 2 delays the first. */
const STREAMING_INTERVAL_S = 0.32;

// Qwen3-TTS emits 12.5 tokens per second of audio and does not always stop by
// itself: an empty text ran for 41 s. Slow, sad Korean and Japanese measured
// up to 0.23 s per character, so this cuts off only what has run away.
const TOKENS_PER_SECOND = 12.5;
const MAX_SECONDS_PER_CHAR = 0.4;
const MAX_SECONDS_BASE = 10;

export interface MlxAudioTTSConfig {
  /** @default "http://127.0.0.1:8000" */
  baseUrl?: string;
  /** @default "mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit" */
  defaultModel?: string;
  /** @default "serena" */
  defaultVoice?: string;
  /**
   * The language spoken, by the name the model knows it under (`"english"`,
   * `"korean"`).
   *
   * @default "auto"
   */
  language?: string;
  /**
   * Bounds a buffered request whole, and a streamed one up to its headers.
   *
   * @default 90000
   */
  timeoutMs?: number;
}

/**
 * Server-side TTS over a local `mlx-audio` server's `/v1/audio/speech`
 * (Apple Silicon), checked against Qwen3-TTS CustomVoice on mlx-audio 0.6.9.
 *
 * `TTSOptions.rate` and `pitch` are ignored: Qwen3-TTS has no speed or pitch
 * control in mlx-audio. `instructions` is what shapes delivery.
 */
export class MlxAudioTTSProvider implements TTSProvider {
  private endpoint: string;
  private model: string;
  private voice: string;
  private language: string;
  private timeoutMs: number;

  constructor(config: MlxAudioTTSConfig = {}) {
    const baseUrl = (config.baseUrl || DEFAULT_BASE_URL).replace(/\/$/, "");
    this.endpoint = `${baseUrl}/v1/audio/speech`;
    this.model = config.defaultModel || DEFAULT_MODEL;
    this.voice = config.defaultVoice || DEFAULT_VOICE;
    this.language = config.language || DEFAULT_LANGUAGE;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  setVoice(voice: string): void {
    this.voice = voice;
  }

  setModel(model: string): void {
    this.model = model;
  }

  /** The whole line as a WAV file. */
  async generateSpeech(
    text: string,
    options?: TTSOptions,
  ): Promise<ArrayBuffer> {
    return this.request(
      text,
      options,
      { response_format: "wav" },
      "audio/wav",
      undefined,
      (response) => response.arrayBuffer(),
    );
  }

  async generateSpeechStream(
    text: string,
    options?: TTSOptions,
    signal?: AbortSignal,
  ): Promise<TTSPcmStream> {
    return this.request(
      text,
      options,
      {
        response_format: "pcm",
        stream: true,
        streaming_interval: STREAMING_INTERVAL_S,
      },
      "audio/pcm",
      signal,
      async (response) => ({
        body: classifyFailures(response.body!, signal),
        format: PCM_FORMAT,
      }),
    );
  }

  private async request<T>(
    text: string,
    options: TTSOptions | undefined,
    format: Record<string, unknown>,
    mediaType: string,
    signal: AbortSignal | undefined,
    consume: (response: Response) => Promise<T>,
  ): Promise<T> {
    if (text.trim() === "") {
      throw new CharivoProviderError("mlx-audio TTS needs a non-empty text");
    }

    // Not `fetchWithTimeout`: that unwires the caller's signal once the
    // response is handed back, and a streamed body has to stay abortable for
    // as long as it plays.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), this.timeoutMs);

    try {
      const response = await fetch(this.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.model,
          input: text,
          voice: options?.voice || this.voice,
          ...(options?.instructions ? { instruct: options.instructions } : {}),
          lang_code: this.language,
          max_tokens: maxTokens(text),
          ...format,
        }),
        signal: signal
          ? AbortSignal.any([signal, deadline.signal])
          : deadline.signal,
      });

      if (!response.ok) {
        throw new CharivoProviderError(
          `mlx-audio TTS Error: ${(await response.text()).slice(0, 300) || response.status}`,
        );
      }

      // Another program may hold the port, and its bytes would play as noise.
      const type = response.headers.get("content-type") ?? "no content type";
      if (!type.toLowerCase().startsWith(mediaType) || !response.body) {
        void response.body?.cancel().catch(() => undefined);
        throw new CharivoProviderError(
          `mlx-audio TTS Error: expected ${mediaType}, got "${type}"`,
        );
      }

      return await consume(response);
    } catch (error) {
      if (signal?.aborted && error === signal.reason) {
        // The caller's own cancellation, not a failure of the provider.
        throw error;
      }
      if (deadline.signal.aborted) {
        throw new CharivoTimeoutError(
          `mlx-audio TTS request timed out after ${this.timeoutMs}ms`,
          { cause: error },
        );
      }
      throw toCharivoError("provider", error, "mlx-audio TTS request failed");
    } finally {
      clearTimeout(timer);
    }
  }
}

export function createMlxAudioTTSProvider(
  config?: MlxAudioTTSConfig,
): MlxAudioTTSProvider {
  return new MlxAudioTTSProvider(config);
}

/**
 * The server sends its headers before it generates, so a line it cannot speak
 * (an unknown voice) and a dropped connection both break the body, with a raw
 * fetch error. The caller's own abort stays as it is.
 */
function classifyFailures(
  upstream: ReadableStream<Uint8Array>,
  signal: AbortSignal | undefined,
): ReadableStream<Uint8Array> {
  const reader = upstream.getReader();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        throw signal?.aborted && error === signal.reason
          ? error
          : toCharivoError("provider", error, "mlx-audio TTS stream failed");
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

function maxTokens(text: string): number {
  return Math.ceil(
    TOKENS_PER_SECOND * (MAX_SECONDS_BASE + text.length * MAX_SECONDS_PER_CHAR),
  );
}
