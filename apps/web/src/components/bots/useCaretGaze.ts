import { useEffect, useRef } from "react";

import { composerCaretPoint, faceOf, GAZE_AHEAD, gazeTowards } from "./botGaze.ts";
import type { GazePoint } from "./live2dMount.ts";

/** After this long without typing, the character looks ahead again. */
const GAZE_IDLE_MS = 2500;

/**
 * While the user types in the composer, the character looks at the caret; it
 * looks ahead again once typing stops. Reduced motion keeps it looking ahead.
 */
export function useCaretGaze(face: () => DOMRect | null): () => GazePoint {
  const gazeRef = useRef<GazePoint>(GAZE_AHEAD);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows document selection changes, which React does not own
  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let idle: ReturnType<typeof setTimeout> | null = null;
    const follow = () => {
      if (reducedMotion.matches) return;
      const caret = composerCaretPoint(document.getSelection());
      const rect = face();
      if (caret === null || rect === null) return;
      gazeRef.current = gazeTowards(caret, faceOf(rect), {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      if (idle !== null) clearTimeout(idle);
      idle = setTimeout(() => {
        gazeRef.current = GAZE_AHEAD;
      }, GAZE_IDLE_MS);
    };
    const settle = () => {
      if (reducedMotion.matches) gazeRef.current = GAZE_AHEAD;
    };
    document.addEventListener("selectionchange", follow);
    reducedMotion.addEventListener("change", settle);
    return () => {
      document.removeEventListener("selectionchange", follow);
      reducedMotion.removeEventListener("change", settle);
      if (idle !== null) clearTimeout(idle);
    };
  }, [face, gazeRef]);
  return () => gazeRef.current;
}
