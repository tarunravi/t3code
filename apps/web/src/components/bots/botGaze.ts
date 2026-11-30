import type { GazePoint } from "./live2dMount.ts";

interface Point {
  readonly x: number;
  readonly y: number;
}

const clampUnit = (value: number) => Math.max(-1, Math.min(1, value));

/** Straight ahead: where the character settles when nobody is typing. */
export const GAZE_AHEAD: GazePoint = { x: 0, y: 0 };

/**
 * Where the character looks for a screen point, such as the composer caret.
 * Half the viewport away from the face is a full turn; Live2D's y points up,
 * so a caret below the face looks down.
 */
export function gazeTowards(
  target: Point,
  face: Point,
  viewport: { readonly width: number; readonly height: number },
): GazePoint {
  const spanX = Math.max(1, viewport.width / 2);
  const spanY = Math.max(1, viewport.height / 2);
  return {
    x: clampUnit((target.x - face.x) / spanX),
    y: clampUnit((face.y - target.y) / spanY),
  };
}

/** The face sits about a quarter of the way down the framed figure, centred. */
export const faceOf = (rect: {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}): Point => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height * 0.25 });

/**
 * The caret's screen point while the selection is in a composer editor, or
 * null. An empty line gives an empty caret box, so the editor's own start
 * stands in for it.
 */
export function composerCaretPoint(selection: Selection | null): Point | null {
  if (selection === null || selection.rangeCount === 0) return null;
  const anchor = selection.anchorNode;
  const element = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
  const editor = element?.closest('[data-testid="composer-editor"]') ?? null;
  if (editor === null) return null;
  const caret = selection.getRangeAt(0).getBoundingClientRect();
  if (caret.width > 0 || caret.height > 0)
    return { x: caret.left, y: caret.top + caret.height / 2 };
  const box = editor.getBoundingClientRect();
  return { x: box.left, y: box.top + box.height / 2 };
}
