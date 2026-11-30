import { describe, expect, it } from "vite-plus/test";

import { faceOf, GAZE_AHEAD, GAZE_RANGE, gazeTowardsPointer } from "./botGaze.ts";

describe("gazeTowardsPointer", () => {
  const stage = { left: 0, top: 0, width: 800, height: 1000 };

  it("looks straight ahead by default and at a pointer on the face", () => {
    expect(GAZE_AHEAD).toEqual({ x: 0, y: 0 });
    expect(gazeTowardsPointer(faceOf(stage), stage)).toEqual({ x: 0, y: 0 });
  });

  it("turns only slightly toward a pointer below and right of the face", () => {
    const gaze = gazeTowardsPointer({ x: 600, y: 500 }, stage);
    expect(gaze.x).toBeCloseTo(0.5 * GAZE_RANGE);
    expect(gaze.y).toBeCloseTo(-0.5 * GAZE_RANGE);
  });

  it("never turns past the small clamped range, however far the pointer is", () => {
    const gaze = gazeTowardsPointer({ x: -5000, y: -5000 }, stage);
    expect(gaze).toEqual({ x: -GAZE_RANGE, y: GAZE_RANGE });
    expect(GAZE_RANGE).toBeLessThanOrEqual(0.3);
  });
});

describe("faceOf", () => {
  it("puts the face a quarter of the way down the figure, centred", () => {
    expect(faceOf({ left: 1200, top: 40, width: 400, height: 800 })).toEqual({ x: 1400, y: 240 });
  });
});
