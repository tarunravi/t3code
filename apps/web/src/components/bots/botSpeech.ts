import {
  VOWEL_VISEMES,
  visemeShapeAt,
  visemeTrack,
  type SpeechTimestamps,
  type VowelViseme,
} from "@t3tools/bots/voice";

import { fetchPrimaryEnvironment } from "~/environments/primary/primaryFetch";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";

import type { MouthFrame } from "./live2dMount.ts";

export interface SpeechClip {
  readonly audioBase64: string;
  readonly contentType: string;
  readonly durationSeconds: number;
  readonly timestamps: SpeechTimestamps | null;
}

let context: AudioContext | null = null;

/**
 * The page's one audio context. Browsers start it suspended until a click, so
 * the voice-mode and microphone buttons call this first.
 */
export function unlockAudio(): AudioContext | null {
  try {
    context ??= new AudioContext();
    if (context.state === "suspended") void context.resume();
    return context;
  } catch {
    return null;
  }
}

/** `POST /api/bots/<handle>/speech`. Null when the server has no voice. */
export async function fetchSpeech(handle: string, text: string): Promise<SpeechClip | null> {
  try {
    const response = await fetchPrimaryEnvironment(
      resolvePrimaryEnvironmentHttpUrl(`/api/bots/${encodeURIComponent(handle)}/speech`),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      },
    );
    if (!response.ok) return null;
    return (await response.json()) as SpeechClip;
  } catch {
    return null;
  }
}

function decodeBase64(value: string): ArrayBuffer {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

/** Loudness envelope frames per second. */
const ENVELOPE_RATE = 60;
/** Quieter than this share of the clip's loud level is a closed mouth. */
const SILENCE_SHARE = 0.12;
const ATTACK = 0.55;
const RELEASE = 0.3;

/**
 * The clip's loudness per frame, scaled so its loud parts read 1. Read from the
 * decoded audio itself, so the mouth does not depend on the output device.
 */
function loudnessEnvelope(buffer: AudioBuffer): Float32Array {
  const samples = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(buffer.sampleRate / ENVELOPE_RATE));
  const frames = new Float32Array(Math.ceil(samples.length / step));
  for (let frame = 0; frame < frames.length; frame += 1) {
    let sum = 0;
    const start = frame * step;
    const end = Math.min(samples.length, start + step);
    for (let index = start; index < end; index += 1) {
      const sample = samples[index] ?? 0;
      sum += sample * sample;
    }
    frames[frame] = Math.sqrt(sum / Math.max(1, end - start));
  }
  const sorted = Array.from(frames).toSorted((left, right) => left - right);
  const loud = sorted[Math.floor(sorted.length * 0.9)] ?? 0;
  if (loud <= 0) return frames.fill(0);
  for (let frame = 0; frame < frames.length; frame += 1) {
    const level = (frames[frame] ?? 0) / loud;
    frames[frame] = Math.min(1, Math.max(0, (level - SILENCE_SHARE) / (1 - SILENCE_SHARE)));
  }
  return frames;
}

export interface SpeechPlayback {
  /** The mouth for this frame. Read by the Live2D model every tick. */
  readonly mouth: () => MouthFrame | null;
  readonly stop: () => void;
  readonly finished: Promise<void>;
}

/**
 * Plays a clip and drives the mouth from it: how wide from the audio's
 * loudness, which of the rig's A/I/U/E/O shapes from phonemes estimated off
 * the TTS character timings. Text-timed visemes, not phonemes from the audio.
 */
export async function playSpeech(clip: SpeechClip): Promise<SpeechPlayback | null> {
  const audio = unlockAudio();
  if (audio === null) return null;
  let buffer: AudioBuffer;
  try {
    buffer = await audio.decodeAudioData(decodeBase64(clip.audioBase64));
  } catch {
    return null;
  }
  const envelope = loudnessEnvelope(buffer);
  const timestamps = clip.timestamps;
  const track = timestamps === null ? null : visemeTrack(timestamps.chars);
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(audio.destination);
  const startedAt = audio.currentTime;
  let open = 0;
  let form = 0;
  const vowels: Record<VowelViseme, number> = { A: 0, I: 0, U: 0, E: 0, O: 0 };
  let playing = true;
  const finished = new Promise<void>((resolve) => {
    source.addEventListener("ended", () => {
      playing = false;
      resolve();
    });
  });
  source.start();
  return {
    mouth: () => {
      if (!playing) return null;
      const seconds = audio.currentTime - startedAt;
      const shape =
        timestamps === null || track === null
          ? { vowel: "A" as const, openScale: 0.8, form: 0.1 }
          : visemeShapeAt(track, timestamps, seconds);
      const level = envelope[Math.floor(seconds * ENVELOPE_RATE)] ?? 0;
      const target = level * shape.openScale;
      open += (target - open) * (target > open ? ATTACK : RELEASE);
      form += (shape.form - form) * 0.35;
      for (const vowel of VOWEL_VISEMES) {
        const goal = shape.vowel === vowel ? Math.min(1, level * 1.2) : 0;
        vowels[vowel] += (goal - vowels[vowel]) * (goal > vowels[vowel] ? ATTACK : RELEASE);
      }
      return { open, form, vowels: { ...vowels } };
    },
    stop: () => {
      if (!playing) return;
      playing = false;
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
    },
    finished,
  };
}
