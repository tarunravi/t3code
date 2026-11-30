import type { DesktopPetState } from "@t3tools/contracts";

/**
 * The desktop pet's behaviour, kept free of the DOM and pixi so it can be
 * tested: which state it is in, which one-shot is playing, and the procedural
 * movement for any moment.
 */

export type PetOneShot = "celebrate" | "failed" | "ask";

export interface PetMotionState {
  readonly state: DesktopPetState;
  readonly oneShot: { readonly kind: PetOneShot; readonly startedAt: number } | null;
  /** Event ids already played, newest last, so a resent signal never replays one. */
  readonly played: readonly string[];
  /** When the state last changed, so a long idle can stop drawing. */
  readonly changedAt: number;
}

export interface PetFrame {
  readonly lift: number;
  readonly squash: number;
  readonly parameters: Readonly<Record<string, number>>;
}

export interface PetCue {
  /** Rig motion groups to start now, in order. */
  readonly motions: readonly string[];
  readonly expression: string;
}

const ONE_SHOT_MS: Readonly<Record<PetOneShot, number>> = {
  celebrate: 2_400,
  failed: 1_400,
  ask: 900,
};
const KEEP_PLAYED = 32;
/** Idle keeps breathing this long at a low rate, then the pet stops drawing. */
export const PET_IDLE_DRAW_MS = 60_000;
/** Working bounce: hops per second and height as a share of the figure. */
const BOUNCE_HZ = 1.6;
const BOUNCE_LIFT = 0.035;

export const INITIAL_PET_MOTION: PetMotionState = {
  state: "idle",
  oneShot: null,
  played: [],
  changedAt: 0,
};

const ONE_SHOT_FOR_EVENT = {
  done: "celebrate",
  failed: "failed",
  "needs-input": "ask",
} as const satisfies Record<string, PetOneShot>;

/**
 * Takes a new signal: the steady state changes at once, and an event not played
 * before starts its one-shot, which then finishes before the steady state shows.
 */
export function applyPetSignal(
  machine: PetMotionState,
  signal: {
    readonly state: DesktopPetState;
    readonly event: { readonly kind: keyof typeof ONE_SHOT_FOR_EVENT; readonly id: string } | null;
  },
  now: number,
): PetMotionState {
  let next: PetMotionState =
    signal.state === machine.state ? machine : { ...machine, state: signal.state, changedAt: now };
  const event = signal.event;
  if (event !== null && !machine.played.includes(event.id)) {
    next = {
      ...next,
      oneShot: { kind: ONE_SHOT_FOR_EVENT[event.kind], startedAt: now },
      played: [...machine.played, event.id].slice(-KEEP_PLAYED),
      changedAt: now,
    };
  }
  return next;
}

/** Drops a one-shot that has finished. */
export function settlePetMotion(machine: PetMotionState, now: number): PetMotionState {
  const shot = machine.oneShot;
  if (shot === null || now - shot.startedAt < ONE_SHOT_MS[shot.kind]) return machine;
  return { ...machine, oneShot: null, changedAt: now };
}

/** The face and motions to start when the state or one-shot changes. */
export function petCue(
  machine: PetMotionState,
  rig: { readonly canWave: boolean; readonly reducedMotion: boolean },
): PetCue {
  const motions = (groups: readonly string[]) => (rig.reducedMotion ? [] : groups);
  switch (machine.oneShot?.kind) {
    case "celebrate":
      // Lumi waves while she jumps. Kai has no arm rig yet, so he nods instead.
      return { motions: motions(rig.canWave ? ["Wave"] : ["Nod"]), expression: "happy" };
    case "failed":
      return { motions: motions(["Shake"]), expression: "sad" };
    case "ask":
      return { motions: motions(["TiltLeft"]), expression: "surprised" };
    default:
      break;
  }
  switch (machine.state) {
    case "working":
      return { motions: [], expression: "focused" };
    case "needs-input":
      return { motions: [], expression: "surprised" };
    case "blocked":
      return { motions: [], expression: "sad" };
    case "ready":
      return { motions: [], expression: "smile" };
    default:
      return { motions: [], expression: "neutral" };
  }
}

function easeOut(t: number): number {
  return 1 - (1 - t) ** 2;
}

function easeIn(t: number): number {
  return t * t;
}

/** One jump: crouch, rise, fall, land. `height` is a share of the figure. */
function jump(elapsed: number, height: number): PetFrame | null {
  const crouch = 120;
  const rise = 250;
  const fall = 220;
  const land = 180;
  if (elapsed < 0) return null;
  if (elapsed < crouch) {
    const t = elapsed / crouch;
    return { lift: 0, squash: 1 - 0.08 * t, parameters: { ParamBodyAngleY: -8 * t } };
  }
  if (elapsed < crouch + rise) {
    const t = (elapsed - crouch) / rise;
    return {
      lift: height * easeOut(t),
      squash: 0.92 + 0.11 * t,
      parameters: { ParamBodyAngleY: 6, ParamAngleY: 10 * t },
    };
  }
  if (elapsed < crouch + rise + fall) {
    const t = (elapsed - crouch - rise) / fall;
    return {
      lift: height * (1 - easeIn(t)),
      squash: 1.03 - 0.03 * t,
      parameters: { ParamBodyAngleY: 6 - 10 * t, ParamAngleY: 10 * (1 - t) },
    };
  }
  if (elapsed < crouch + rise + fall + land) {
    const t = (elapsed - crouch - rise - fall) / land;
    return {
      lift: 0,
      squash: 1 - 0.09 * Math.sin(Math.PI * t),
      parameters: { ParamBodyAngleY: -4 * (1 - t) },
    };
  }
  return null;
}

const REST: PetFrame = { lift: 0, squash: 1, parameters: {} };

/**
 * Procedural movement for this moment. Working bounces; a finished turn jumps
 * (twice); a question hops; a failure droops. Reduced motion stays still.
 */
export function petFrame(machine: PetMotionState, now: number, reducedMotion: boolean): PetFrame {
  if (reducedMotion) return REST;
  const shot = machine.oneShot;
  if (shot !== null) {
    const elapsed = now - shot.startedAt;
    if (shot.kind === "celebrate") return jump(elapsed, 0.18) ?? jump(elapsed - 950, 0.08) ?? REST;
    if (shot.kind === "ask") return jump(elapsed, 0.06) ?? REST;
    const t = Math.min(1, elapsed / 400);
    return {
      lift: 0,
      squash: 1 - 0.02 * t,
      parameters: { ParamAngleY: -8 * t, ParamBodyAngleY: -4 * t },
    };
  }
  switch (machine.state) {
    case "working": {
      const phase = ((now - machine.changedAt) / 1_000) * BOUNCE_HZ * Math.PI;
      const hop = Math.abs(Math.sin(phase));
      return {
        lift: BOUNCE_LIFT * hop,
        // A small squash as the feet touch down.
        squash: 1 - 0.04 * Math.max(0, 1 - hop * 5),
        parameters: { ParamBodyAngleY: 4 * hop, ParamAngleZ: 3 * Math.cos(phase) },
      };
    }
    case "needs-input": {
      // A small hop every four seconds, so a waiting question catches the eye.
      const elapsed = (now - machine.changedAt) % 4_000;
      return jump(elapsed - 3_000, 0.05) ?? REST;
    }
    case "blocked":
      return { lift: 0, squash: 0.98, parameters: { ParamAngleY: -8, ParamBodyAngleY: -4 } };
    default:
      return REST;
  }
}

/**
 * How fast to draw: smooth while anything moves, slow while the rig only
 * breathes, and not at all after a long rest or while hidden.
 */
export function petDrawRate(
  machine: PetMotionState,
  now: number,
  options: { readonly visible: boolean; readonly reducedMotion: boolean },
): number {
  if (!options.visible) return 0;
  if (options.reducedMotion) return now - machine.changedAt < 2_000 ? 10 : 0;
  if (machine.oneShot !== null || machine.state === "working" || machine.state === "needs-input") {
    return 24;
  }
  return now - machine.changedAt < PET_IDLE_DRAW_MS ? 10 : 0;
}
