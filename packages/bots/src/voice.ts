/**
 * Bot voices. Speech goes through xAI text to speech, the same provider
 * Forge's realtime voice uses, and Forge's voice pick: `ara` reads female,
 * `rex` male. A bot's own `voice` setting wins over its character's default.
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

export function botVoice(character: string, configured: string | null | undefined): string {
  if (configured !== null && configured !== undefined && voiceIdAllowed(configured)) {
    return configured;
  }
  return DEFAULT_BOT_VOICES[character] ?? FALLBACK_BOT_VOICE;
}

/**
 * A reply as plain words: code blocks, images, link targets, bare URLs and
 * markdown marks dropped, whitespace collapsed. Captions and speech share it.
 */
export function plainText(reply: string): string {
  return reply
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/https?:\/\/\S+/gu, " ")
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+\.)\s+/gmu, "")
    .replace(/(\*\*|__|~~)(.+?)\1/gu, "$2")
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,!?:;]|$)/gmu, "$1$2")
    .replace(/[*~>#|]/gu, "")
    .replace(/([^\s.!?:;,])[ \t]*\n\s*/gu, "$1. ")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * The words worth saying: `plainText`, clipped at a sentence end under
 * `MAX_SPOKEN_CHARS` when one exists.
 */
export function spokenText(reply: string): string {
  const plain = plainText(reply);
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

/** Index of the character spoken at `seconds` into the clip, or -1 in a gap. */
export function charIndexAt(timestamps: SpeechTimestamps, seconds: number): number {
  const { times } = timestamps;
  let low = 0;
  let high = times.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const span = times[mid];
    if (span === undefined) return -1;
    if (seconds < span[0]) high = mid - 1;
    else if (seconds > span[1]) low = mid + 1;
    else return mid;
  }
  return -1;
}

/** The five Cubism vowel shapes the rigs carry, plus lips shut and other consonants. */
export type Viseme = "A" | "I" | "U" | "E" | "O" | "closed" | "consonant";
export const VOWEL_VISEMES = ["A", "I", "U", "E", "O"] as const;
export type VowelViseme = (typeof VOWEL_VISEMES)[number];
/** Cubism standard vowel parameter for each viseme. */
export const VISEME_PARAMS: Readonly<Record<VowelViseme, string>> = {
  A: "ParamA",
  I: "ParamI",
  U: "ParamU",
  E: "ParamE",
  O: "ParamO",
};

// Vowel teams read as the sound they make, one viseme per letter.
const TEAMS: ReadonlyArray<readonly [string, readonly [Viseme, Viseme]]> = [
  ["ee", ["I", "I"]],
  ["ea", ["I", "I"]],
  ["ie", ["I", "I"]],
  ["ei", ["E", "I"]],
  ["ey", ["E", "I"]],
  ["oo", ["U", "U"]],
  ["ou", ["A", "U"]],
  ["ow", ["O", "U"]],
  ["oa", ["O", "O"]],
  ["ai", ["E", "I"]],
  ["ay", ["E", "I"]],
  ["au", ["O", "O"]],
  ["aw", ["O", "O"]],
  ["oi", ["O", "I"]],
  ["oy", ["O", "I"]],
  ["ue", ["U", "U"]],
  ["ew", ["U", "U"]],
];
const VOWEL_LETTERS = new Set(["a", "e", "i", "o", "u"]);
const SINGLE: Readonly<Record<string, Viseme>> = { a: "A", e: "E", i: "I", o: "O", u: "U" };
const CLOSED_LETTERS = new Set(["m", "b", "p"]);

function wordVisemes(word: string): Viseme[] {
  const out: Viseme[] = [];
  const last = word.length - 1;
  for (let index = 0; index <= last; index += 1) {
    const letter = word[index] ?? "";
    const team = TEAMS.find(([pair]) => word.startsWith(pair, index));
    if (team !== undefined) {
      out.push(team[1][0], team[1][1]);
      index += 1;
      continue;
    }
    const vowel = SINGLE[letter];
    if (vowel !== undefined) {
      // Silent final e ("make"), and the long vowel it leaves behind.
      if (
        letter === "e" &&
        index === last &&
        index >= 2 &&
        !VOWEL_LETTERS.has(word[index - 1] ?? "")
      ) {
        out.push("consonant");
        continue;
      }
      const magicE =
        index === last - 2 && word[last] === "e" && !VOWEL_LETTERS.has(word[index + 1] ?? "");
      if (magicE && letter === "a") out.push("E");
      else if (magicE && letter === "i") out.push("A");
      else out.push(vowel);
      continue;
    }
    if (letter === "y") {
      out.push(index > 0 && !VOWEL_LETTERS.has(word[index - 1] ?? "") ? "I" : "consonant");
    } else if (letter === "w" && index < last) {
      out.push("U");
    } else {
      out.push(CLOSED_LETTERS.has(letter) ? "closed" : "consonant");
    }
  }
  return out;
}

/**
 * Estimated visemes, one per TTS character: English spelling rules turn each
 * word's letters into vowel shapes, lips-shut (m, b, p) or other consonants.
 * Spaces and punctuation get null. Rough phonemes from text, not from audio.
 */
export function visemeTrack(chars: ReadonlyArray<string>): ReadonlyArray<Viseme | null> {
  const track: Array<Viseme | null> = chars.map(() => null);
  let start = -1;
  const flush = (end: number) => {
    if (start < 0) return;
    const word = chars.slice(start, end).join("").toLowerCase();
    wordVisemes(word).forEach((viseme, offset) => {
      track[start + offset] = viseme;
    });
    start = -1;
  };
  chars.forEach((char, index) => {
    if (/^[\p{L}\p{N}']$/u.test(char)) {
      if (start < 0) start = index;
    } else {
      flush(index);
    }
  });
  flush(chars.length);
  return track;
}

/** How a viseme shapes the mouth: vowel shape, opening scale and Cubism `ParamMouthForm`. */
export interface VisemeShape {
  readonly vowel: VowelViseme | null;
  readonly openScale: number;
  readonly form: number;
}

const SHAPES: Readonly<Record<VowelViseme, VisemeShape>> = {
  A: { vowel: "A", openScale: 1, form: 0.2 },
  I: { vowel: "I", openScale: 0.45, form: 0.9 },
  U: { vowel: "U", openScale: 0.35, form: -0.9 },
  E: { vowel: "E", openScale: 0.6, form: 0.7 },
  O: { vowel: "O", openScale: 0.7, form: -0.7 },
};
const CLOSED_SHAPE: VisemeShape = { vowel: null, openScale: 0, form: 0 };
const REST_SHAPE: VisemeShape = { vowel: null, openScale: 0.5, form: 0.1 };

/**
 * The mouth at `seconds` into a clip. A consonant borrows the nearest vowel in
 * its word at half strength, so the mouth moves through words, not letters.
 */
export function visemeShapeAt(
  track: ReadonlyArray<Viseme | null>,
  timestamps: SpeechTimestamps,
  seconds: number,
): VisemeShape {
  const index = charIndexAt(timestamps, seconds);
  const viseme = index < 0 ? null : (track[index] ?? null);
  if (viseme === null) return REST_SHAPE;
  if (viseme === "closed") return CLOSED_SHAPE;
  if (viseme !== "consonant") return SHAPES[viseme];
  for (let step = 1; step <= 2; step += 1) {
    for (const near of [track[index + step], track[index - step]]) {
      if (near === null || near === undefined) continue;
      if (near !== "closed" && near !== "consonant") {
        const shape = SHAPES[near];
        return { ...shape, openScale: shape.openScale * 0.5 };
      }
    }
  }
  return REST_SHAPE;
}
