/**
 * Bot voices. Speech goes through xAI text to speech, the same provider
 * Forge's realtime voice uses, and Forge's voice pick: `ara` reads female,
 * `rex` male. A bot's own `voice` setting wins over these defaults.
 */
export const DEFAULT_BOT_VOICES: Readonly<Record<string, string>> = {
  lumi: "ara",
  kai: "rex",
};
export const FALLBACK_BOT_VOICE = "eve";

/** Longest reply the stage reads aloud. TTS bills per character, so this caps a turn's cost. */
export const MAX_SPOKEN_CHARS = 600;

/** Longest clip voice input sends for transcription. */
export const MAX_VOICE_INPUT_BYTES = 4 * 1024 * 1024;

const VOICE_ID = /^[a-z][a-z0-9_-]{1,31}$/u;

export function voiceIdAllowed(value: string): boolean {
  return VOICE_ID.test(value);
}

export function botVoice(handle: string, configured: string | null | undefined): string {
  if (configured !== null && configured !== undefined && voiceIdAllowed(configured)) {
    return configured;
  }
  return DEFAULT_BOT_VOICES[handle] ?? FALLBACK_BOT_VOICE;
}

/**
 * The words worth saying. Code blocks, links and markdown marks are dropped so
 * the voice reads the reply, not its formatting. Clipped at a sentence end
 * under `MAX_SPOKEN_CHARS` when one exists.
 */
export function spokenText(reply: string): string {
  const plain = reply
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/https?:\/\/\S+/gu, " ")
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+\.)\s+/gmu, "")
    .replace(/[*_~>#|]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (plain.length <= MAX_SPOKEN_CHARS) return plain;
  const clipped = plain.slice(0, MAX_SPOKEN_CHARS);
  const end = Math.max(
    clipped.lastIndexOf(". "),
    clipped.lastIndexOf("! "),
    clipped.lastIndexOf("? "),
  );
  return end > MAX_SPOKEN_CHARS / 2 ? clipped.slice(0, end + 1) : clipped;
}

export interface SpeechTimestamps {
  readonly chars: ReadonlyArray<string>;
  readonly times: ReadonlyArray<readonly [number, number]>;
}

/** Character spoken at `seconds` into the clip, or null in a gap. */
export function charAt(timestamps: SpeechTimestamps, seconds: number): string | null {
  const { chars, times } = timestamps;
  let low = 0;
  let high = times.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const span = times[mid];
    if (span === undefined) return null;
    if (seconds < span[0]) high = mid - 1;
    else if (seconds > span[1]) low = mid + 1;
    else return chars[mid] ?? null;
  }
  return null;
}

/**
 * A viseme-lite mouth shape for a letter: `form` is Cubism `ParamMouthForm`
 * (-1 round, 1 wide) and `openScale` scales the loudness-driven opening.
 * Closed lips (m, b, p) shut the mouth.
 */
export function mouthShapeFor(char: string | null): { form: number; openScale: number } {
  const letter = char?.toLowerCase() ?? "";
  if (letter === "a") return { form: 0.2, openScale: 1 };
  if (letter === "e" || letter === "i" || letter === "y") return { form: 0.9, openScale: 0.6 };
  if (letter === "o" || letter === "u" || letter === "w") return { form: -0.8, openScale: 0.75 };
  if (letter === "m" || letter === "b" || letter === "p") return { form: 0, openScale: 0.05 };
  return { form: 0.1, openScale: 0.85 };
}
