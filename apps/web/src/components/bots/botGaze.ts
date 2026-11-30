import type { GazePoint } from "./live2dMount.ts";

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const clampUnit = (value: number) => Math.max(-1, Math.min(1, value));

/** Straight at the viewer: where the character looks unless the pointer is over it. */
export const GAZE_AHEAD: GazePoint = { x: 0, y: 0 };

/**
 * The furthest the pointer can turn the character, as a share of the rig's full
 * focus range. The Live2D focus maps 1 to a 30° head turn plus a roll of x·y·30°,
 * which tears auto-rigged faces (glasses slide off the eyes); 0.25 keeps the turn
 * under 8° and the roll under 2°.
 */
export const GAZE_RANGE = 0.25;

/** The face sits about a quarter of the way down the framed figure, centred. */
export const faceOf = (rect: Box): Point => ({
  x: rect.left + rect.width / 2,
  y: rect.top + rect.height * 0.25,
});

/**
 * Where the character looks while the pointer is over its stage: toward the
 * pointer, at most `GAZE_RANGE` either way. Half the stage away from the face is
 * the full range. Live2D's y points up, so a pointer below the face looks down.
 */
export function gazeTowardsPointer(pointer: Point, stage: Box): GazePoint {
  const face = faceOf(stage);
  const spanX = Math.max(1, stage.width / 2);
  const spanY = Math.max(1, stage.height / 2);
  return {
    x: clampUnit((pointer.x - face.x) / spanX) * GAZE_RANGE,
    y: clampUnit((face.y - pointer.y) / spanY) * GAZE_RANGE,
  };
}
