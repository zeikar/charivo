import OpenAI from "openai";
import {
  CharivoStateError,
  CharivoTimeoutError,
  TTSProvider,
  TTSOptions,
  toCharivoError,
} from "@charivo/core";

type OpenAITTSModel = "tts-1" | "tts-1-hd" | "gpt-4o-mini-tts";
const REQUEST_TIMEOUT_MS = 30_000;

export interface OpenAITTSConfig {
  apiKey: string;
  defaultVoice?:
    | "alloy"
    | "echo"
    | "fable"
    | "marin"
    | "onyx"
    | "nova"
    | "shimmer";
  defaultModel?: OpenAITTSModel;
  dangerouslyAllowBrowser?: boolean;
}

export class OpenAITTSProvider implements TTSProvider {
  private openai: OpenAI;
  private defaultVoice: string;
  private defaultModel: OpenAITTSModel;

  constructor(config: OpenAITTSConfig) {
    if (typeof window !== "undefined" && !config.dangerouslyAllowBrowser) {
      throw new CharivoStateError(
        "OpenAI provider is for server-side use only. Set dangerouslyAllowBrowser: true for testing",
      );
    }

    this.openai = new OpenAI({
      apiKey: config.apiKey,
      dangerouslyAllowBrowser: config.dangerouslyAllowBrowser,
    });
    this.defaultVoice = config.defaultVoice || "marin";
    this.defaultModel = config.defaultModel || "gpt-4o-mini-tts";
  }

  setVoice(voice: string): void {
    this.defaultVoice = voice;
  }

  setModel(model: OpenAITTSModel): void {
    this.defaultModel = model;
  }

  async generateSpeech(
    text: string,
    options?: TTSOptions,
  ): Promise<ArrayBuffer> {
    try {
      return await withTimeout(
        (async () => {
          const response = await this.openai.audio.speech.create({
            model: this.defaultModel,
            voice: options?.voice || this.defaultVoice,
            input: text,
            speed: options?.rate || 1.0,
            // The tts-1 models have no style control.
            ...(options?.instructions && this.defaultModel === "gpt-4o-mini-tts"
              ? { instructions: options.instructions }
              : {}),
            format: "wav",
          } as Parameters<typeof this.openai.audio.speech.create>[0]);

          return await response.arrayBuffer();
        })(),
        `OpenAI TTS request timed out after ${REQUEST_TIMEOUT_MS}ms`,
      );
    } catch (error) {
      throw toCharivoError("provider", error, "OpenAI TTS request failed");
    }
  }
}

export function createOpenAITTSProvider(
  config: OpenAITTSConfig,
): OpenAITTSProvider {
  return new OpenAITTSProvider(config);
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMessage: string,
): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new CharivoTimeoutError(timeoutMessage)),
      REQUEST_TIMEOUT_MS,
    );
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}
