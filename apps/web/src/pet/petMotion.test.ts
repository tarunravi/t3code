import { describe, expect, it } from "vite-plus/test";

import {
  applyPetSignal,
  INITIAL_PET_MOTION,
  PET_IDLE_DRAW_MS,
  petCue,
  petDrawRate,
  petFrame,
  settlePetMotion,
} from "./petMotion.ts";

const lumi = { canWave: true, reducedMotion: false };
const kai = { canWave: false, reducedMotion: false };

describe("pet motion", () => {
  it("bounces while working", () => {
    const working = applyPetSignal(INITIAL_PET_MOTION, { state: "working", event: null }, 0);
    const lifts = [0, 150, 300, 450].map((at) => petFrame(working, at, false).lift);
    expect(Math.max(...lifts)).toBeGreaterThan(0.02);
    expect(petFrame(working, 0, false).lift).toBe(0);
    expect(petCue(working, lumi).motions).toEqual([]);
  });

  it("celebrates a finished turn once: Lumi waves, Kai nods, both jump and look happy", () => {
    const done = applyPetSignal(
      INITIAL_PET_MOTION,
      { state: "ready", event: { kind: "done", id: "done:t1:r1" } },
      1_000,
    );
    expect(done.oneShot?.kind).toBe("celebrate");
    expect(petCue(done, lumi)).toEqual({ motions: ["Wave"], expression: "happy" });
    expect(petCue(done, kai)).toEqual({ motions: ["Nod"], expression: "happy" });
    expect(petFrame(done, 1_000 + 300, false).lift).toBeGreaterThan(0.1);
    // The same event again does not restart it.
    const resent = applyPetSignal(
      done,
      { state: "ready", event: { kind: "done", id: "done:t1:r1" } },
      1_500,
    );
    expect(resent.oneShot?.startedAt).toBe(1_000);
    // It finishes, then the steady "ready" face shows.
    const settled = settlePetMotion(resent, 1_000 + 2_500);
    expect(settled.oneShot).toBeNull();
    expect(petCue(settled, lumi)).toEqual({ motions: [], expression: "smile" });
  });

  it("looks distinct when a turn fails or needs input", () => {
    const failed = applyPetSignal(
      INITIAL_PET_MOTION,
      { state: "blocked", event: { kind: "failed", id: "f1" } },
      0,
    );
    expect(petCue(failed, lumi)).toEqual({ motions: ["Shake"], expression: "sad" });
    expect(petFrame(settlePetMotion(failed, 5_000), 5_000, false).parameters.ParamAngleY).toBe(-8);
    const asking = applyPetSignal(
      INITIAL_PET_MOTION,
      { state: "needs-input", event: { kind: "needs-input", id: "q1" } },
      0,
    );
    expect(petCue(asking, lumi)).toEqual({ motions: ["TiltLeft"], expression: "surprised" });
    expect(petCue(settlePetMotion(asking, 2_000), lumi).expression).toBe("surprised");
  });

  it("keeps still under reduced motion: no movement and no motions, only the face", () => {
    const done = applyPetSignal(
      INITIAL_PET_MOTION,
      { state: "working", event: { kind: "done", id: "d" } },
      0,
    );
    expect(petFrame(done, 300, true)).toEqual({ lift: 0, squash: 1, parameters: {} });
    expect(petCue(done, { canWave: true, reducedMotion: true })).toEqual({
      motions: [],
      expression: "happy",
    });
  });

  it("stops drawing when hidden or after a long idle", () => {
    const idle = applyPetSignal(INITIAL_PET_MOTION, { state: "idle", event: null }, 0);
    const working = applyPetSignal(idle, { state: "working", event: null }, 0);
    expect(petDrawRate(working, 10, { visible: true, reducedMotion: false })).toBe(24);
    expect(petDrawRate(working, 10, { visible: false, reducedMotion: false })).toBe(0);
    expect(petDrawRate(idle, 10, { visible: true, reducedMotion: false })).toBe(10);
    expect(petDrawRate(idle, PET_IDLE_DRAW_MS + 1, { visible: true, reducedMotion: false })).toBe(
      0,
    );
  });
});
