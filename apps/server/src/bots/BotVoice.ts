import type { SpeechTimestamps } from "@t3tools/bots/voice";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

/**
 * Bot speech and listening through xAI, the provider Forge's realtime voice
 * uses: `POST /v1/tts` reads a reply aloud and `POST /v1/stt` transcribes
 * voice input. The key comes from `XAI_API_KEY`, or the file named by
 * `XAI_KEY_FILE` (Forge's convention). It never reaches the browser or a log.
 */
export class BotVoiceError extends Schema.TaggedError<BotVoiceError>()("BotVoiceError", {
  reason: Schema.Literals(["no_key", "upstream", "timeout", "empty"]),
  status: Schema.optional(Schema.Number),
}) {
  override get message(): string {
    if (this.reason === "no_key") return "Voice needs XAI_API_KEY on the server.";
    if (this.reason === "empty") return "Nothing to say or hear.";
    if (this.reason === "timeout") return "The voice service took too long.";
    return `The voice service failed${this.status === undefined ? "" : ` (${this.status})`}.`;
  }
}

const TTS_URL = "https://api.x.ai/v1/tts";
const STT_URL = "https://api.x.ai/v1/stt";
const STT_MODEL = "grok-voice-transcribe-2.0";
const TIMEOUT = Duration.seconds(30);

const readKey = Effect.gen(function* () {
  const fromEnv = yield* Config.String("XAI_API_KEY").pipe(Config.option);
  if (fromEnv._tag === "Some" && fromEnv.value.trim().length > 0) return fromEnv.value.trim();
  const file = yield* Config.String("XAI_KEY_FILE").pipe(Config.option);
  if (file._tag === "None" || file.value.trim().length === 0) {
    return yield* new BotVoiceError({ reason: "no_key" });
  }
  const fs = yield* FileSystem.FileSystem;
  const key = (yield* fs.readFileString(file.value.trim())).trim();
  if (key.length === 0 || key.length > 8192) return yield* new BotVoiceError({ reason: "no_key" });
  return key;
}).pipe(
  Effect.catchTags({
    ConfigError: () => Effect.fail(new BotVoiceError({ reason: "no_key" })),
    PlatformError: () => Effect.fail(new BotVoiceError({ reason: "no_key" })),
  }),
);

const call = Effect.fn("BotVoice.call")(
  function* (request: HttpClientRequest.HttpClientRequest) {
    const key = yield* readKey;
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(HttpClientRequest.bearerToken(request, key))
      .pipe(Effect.mapError(() => new BotVoiceError({ reason: "upstream" })));
    // The body may echo request details; only the status leaves here.
    if (response.status < 200 || response.status >= 300) {
      return yield* new BotVoiceError({ reason: "upstream", status: response.status });
    }
    return yield* response.json.pipe(
      Effect.mapError(() => new BotVoiceError({ reason: "upstream", status: response.status })),
    );
  },
  Effect.scoped,
  Effect.timeoutOrElse({
    duration: TIMEOUT,
    orElse: () => Effect.fail(new BotVoiceError({ reason: "timeout" })),
  }),
  Effect.provide(FetchHttpClient.layer),
);

export interface Speech {
  readonly audioBase64: string;
  readonly contentType: string;
  readonly durationSeconds: number;
  readonly timestamps: SpeechTimestamps | null;
  readonly characters: number;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

function timestampsOf(value: unknown): SpeechTimestamps | null {
  const stamps = record(value);
  const chars = stamps.graph_chars;
  const times = stamps.graph_times;
  if (!Array.isArray(chars) || !Array.isArray(times) || chars.length !== times.length) return null;
  const spans: Array<readonly [number, number]> = [];
  for (const span of times) {
    if (!Array.isArray(span) || typeof span[0] !== "number" || typeof span[1] !== "number") {
      return null;
    }
    spans.push([span[0], span[1]]);
  }
  return { chars: chars.map((char) => (typeof char === "string" ? char : "")), times: spans };
}

/** MP3 of `text` in `voice`, with per-letter timings for the mouth. */
export const synthesize = Effect.fn("BotVoice.synthesize")(function* (text: string, voice: string) {
  if (text.trim().length === 0) return yield* new BotVoiceError({ reason: "empty" });
  const body = record(
    yield* call(
      HttpClientRequest.post(TTS_URL).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          text,
          voice_id: voice,
          language: "en",
          with_timestamps: true,
          output_format: { codec: "mp3", sample_rate: 24000, bit_rate: 64000 },
        }),
      ),
    ),
  );
  if (typeof body.audio !== "string" || body.audio.length === 0) {
    return yield* new BotVoiceError({ reason: "empty" });
  }
  return {
    audioBase64: body.audio,
    contentType: typeof body.content_type === "string" ? body.content_type : "audio/mpeg",
    durationSeconds: typeof body.duration === "number" ? body.duration : 0,
    timestamps: timestampsOf(body.audio_timestamps),
    characters: text.length,
  } satisfies Speech;
});

function extensionFor(contentType: string): string {
  if (contentType.includes("ogg")) return "ogg";
  if (contentType.includes("wav")) return "wav";
  if (contentType.includes("mpeg") || contentType.includes("mp3")) return "mp3";
  if (contentType.includes("mp4") || contentType.includes("m4a")) return "m4a";
  return "webm";
}

function sttForm(audio: Uint8Array, contentType: string): FormData {
  const form = new FormData();
  form.append("model", STT_MODEL);
  form.append("language", "en");
  // xAI wants the file last.
  // xAI picks the decoder from the file name, so it needs the right extension.
  form.append(
    "file",
    new Blob([audio], { type: contentType }),
    `voice-input.${extensionFor(contentType)}`,
  );
  return form;
}

/** Text of a recorded clip (webm, ogg, wav or mp3). */
export const transcribe = Effect.fn("BotVoice.transcribe")(function* (
  audio: Uint8Array,
  contentType: string,
) {
  if (audio.byteLength === 0) return yield* new BotVoiceError({ reason: "empty" });
  const body = record(
    yield* call(
      HttpClientRequest.post(STT_URL).pipe(
        HttpClientRequest.bodyFormData(sttForm(audio, contentType)),
      ),
    ),
  );
  return {
    text: typeof body.text === "string" ? body.text.trim() : "",
    durationSeconds: typeof body.duration === "number" ? body.duration : 0,
  };
});
