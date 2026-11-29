/** Cubism mouth parameters a rig is expected to expose. TTS is not wired. */
export const MOUTH_OPEN_PARAM = "ParamMouthOpenY";
export const MOUTH_FORM_PARAM = "ParamMouthForm";

/**
 * Stub hook for lip sync. A TTS pipeline passes PCM samples here and sets
 * `MOUTH_OPEN_PARAM` from the result. This is loudness, not visemes, and it
 * plays no audio.
 */
export function mouthOpenFromSamples(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index] ?? 0;
    sum += sample * sample;
  }
  const rms = Math.sqrt(sum / samples.length);
  if (!Number.isFinite(rms)) return 0;
  return Math.min(1, Math.max(0, rms));
}
