import { describe, expect, it } from "vite-plus/test";

import { faceOf, gazeTowards } from "./botGaze.ts";

describe("gazeTowards", () => {
  const viewport = { width: 1600, height: 1000 };
  const face = { x: 1400, y: 200 };

  it("looks down and to the left at a caret in the composer below and left of the face", () => {
    const gaze = gazeTowards({ x: 1000, y: 700 }, face, viewport);
    expect(gaze.x).toBeCloseTo(-0.5);
    expect(gaze.y).toBeCloseTo(-1);
  });

  it("looks ahead at a caret level with the face", () => {
    expect(gazeTowards(face, face, viewport)).toEqual({ x: 0, y: 0 });
  });

  it("never turns past a full turn", () => {
    const gaze = gazeTowards({ x: -5000, y: -5000 }, face, viewport);
    expect(gaze).toEqual({ x: -1, y: 1 });
  });
});

describe("faceOf", () => {
  it("puts the face a quarter of the way down the figure, centred", () => {
    expect(faceOf({ left: 1200, top: 40, width: 400, height: 800 })).toEqual({ x: 1400, y: 240 });
  });
});
