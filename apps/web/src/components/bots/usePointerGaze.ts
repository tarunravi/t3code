import { useEffect, useRef, useState } from "react";

import { GAZE_AHEAD, gazeTowardsPointer } from "./botGaze.ts";
import type { GazePoint } from "./live2dMount.ts";

/**
 * The character looks straight ahead, and follows the pointer a little while it
 * is over the stage element; leaving the stage relaxes it back. The rig's focus
 * controller eases toward each point, so the motion stays smooth. Reduced motion
 * keeps it looking ahead.
 */
export function usePointerGaze(): {
  readonly stageRef: (element: HTMLElement | null) => void;
  readonly gaze: () => GazePoint;
} {
  const gazeRef = useRef<GazePoint>(GAZE_AHEAD);
  const [stage, setStage] = useState<HTMLElement | null>(null);
  const [gaze] = useState(() => () => gazeRef.current);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows pointer events on the stage element, which React does not own
  useEffect(() => {
    if (stage === null) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const follow = (event: PointerEvent) => {
      gazeRef.current = reducedMotion.matches
        ? GAZE_AHEAD
        : gazeTowardsPointer({ x: event.clientX, y: event.clientY }, stage.getBoundingClientRect());
    };
    const relax = () => {
      gazeRef.current = GAZE_AHEAD;
    };
    stage.addEventListener("pointermove", follow);
    stage.addEventListener("pointerleave", relax);
    return () => {
      stage.removeEventListener("pointermove", follow);
      stage.removeEventListener("pointerleave", relax);
      gazeRef.current = GAZE_AHEAD;
    };
  }, [stage, gazeRef]);
  return { stageRef: setStage, gaze };
}
