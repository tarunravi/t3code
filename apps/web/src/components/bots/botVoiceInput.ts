import { MAX_VOICE_INPUT_BYTES } from "@t3tools/bots/voice";

import { fetchPrimaryEnvironment } from "~/environments/primary/primaryFetch";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";

import { unlockAudio } from "./botSpeech.ts";

/** `POST /api/bots/<handle>/transcribe`. Resolves to the words heard, or null. */
export async function transcribeClip(handle: string, clip: Blob): Promise<string | null> {
  if (clip.size === 0 || clip.size > MAX_VOICE_INPUT_BYTES) return null;
  try {
    const response = await fetchPrimaryEnvironment(
      resolvePrimaryEnvironmentHttpUrl(`/api/bots/${encodeURIComponent(handle)}/transcribe`),
      {
        method: "POST",
        headers: { "content-type": clip.type || "audio/webm" },
        body: clip,
      },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as { text?: string };
    const text = body.text?.trim() ?? "";
    return text === "" ? null : text;
  } catch {
    return null;
  }
}

/** Speech louder than this starts a hands-free clip. */
const VOICE_LEVEL = 0.03;
/** Quiet this long ends a hands-free clip. */
const END_SILENCE_MS = 900;
/** Shorter clips are a cough or a click, not a sentence. */
const MIN_CLIP_MS = 400;
/** A clip never runs past this. */
const MAX_CLIP_MS = 30_000;

export type MicState = "off" | "waiting" | "recording";

/**
 * The microphone for voice mode. Push to talk records between `begin` and
 * `end`. Hands-free listens all the time and records each stretch of speech,
 * ending a clip after a short silence (a loudness gate, which is enough with
 * the browser's echo cancellation and noise suppression on).
 */
export class VoiceInput {
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private lastVoiceAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private handsFree = false;
  private paused = false;

  constructor(
    private readonly onClip: (clip: Blob) => void,
    private readonly onState: (state: MicState) => void,
  ) {}

  private async open(): Promise<boolean> {
    if (this.stream !== null) return true;
    const audio = unlockAudio();
    if (audio === null || navigator.mediaDevices?.getUserMedia === undefined) return false;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      return false;
    }
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    audio.createMediaStreamSource(this.stream).connect(analyser);
    this.analyser = analyser;
    return true;
  }

  private level(): number {
    const analyser = this.analyser;
    if (analyser === null) return 0;
    const samples = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    return Math.sqrt(sum / samples.length);
  }

  private startClip() {
    if (this.stream === null || this.recorder !== null) return;
    const type = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "";
    const recorder = new MediaRecorder(this.stream, type === "" ? undefined : { mimeType: type });
    this.chunks = [];
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    });
    recorder.addEventListener("stop", () => {
      const long = performance.now() - this.startedAt >= MIN_CLIP_MS;
      const clip = new Blob(this.chunks, { type: recorder.mimeType || "audio/webm" });
      this.chunks = [];
      if (long && clip.size > 0) this.onClip(clip);
    });
    this.recorder = recorder;
    this.startedAt = performance.now();
    this.lastVoiceAt = this.startedAt;
    recorder.start();
    this.onState("recording");
  }

  private endClip() {
    const recorder = this.recorder;
    this.recorder = null;
    if (recorder !== null && recorder.state !== "inactive") recorder.stop();
    this.onState(this.handsFree ? "waiting" : "off");
  }

  /** Push to talk: press. */
  async begin() {
    if (!(await this.open())) return false;
    this.startClip();
    return true;
  }

  /** Push to talk: release. */
  end() {
    if (!this.handsFree) this.endClip();
  }

  /** Hands-free on or off. */
  async setHandsFree(on: boolean) {
    this.handsFree = on;
    if (!on) {
      if (this.timer !== null) clearInterval(this.timer);
      this.timer = null;
      this.endClip();
      this.release();
      return true;
    }
    if (!(await this.open())) {
      this.handsFree = false;
      return false;
    }
    this.onState("waiting");
    this.timer ??= setInterval(() => this.tick(), 50);
    return true;
  }

  /** While the bot talks or thinks, hands-free does not listen, so it never hears itself. */
  setPaused(paused: boolean) {
    this.paused = paused;
    if (paused && this.handsFree && this.recorder !== null) this.endClip();
  }

  private tick() {
    if (!this.handsFree || this.paused) return;
    const now = performance.now();
    const loud = this.level() > VOICE_LEVEL;
    if (loud) this.lastVoiceAt = now;
    if (this.recorder === null) {
      if (loud) this.startClip();
      return;
    }
    if (now - this.lastVoiceAt > END_SILENCE_MS || now - this.startedAt > MAX_CLIP_MS) {
      this.endClip();
    }
  }

  private release() {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.analyser = null;
  }

  dispose() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.handsFree = false;
    this.endClip();
    this.release();
  }
}
