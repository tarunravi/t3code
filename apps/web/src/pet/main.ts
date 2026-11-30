import { BOT_COLORS } from "@t3tools/bots/look";
import type { DesktopPetPageState, DesktopPetSignal } from "@t3tools/contracts";

import { mountLive2D, type Live2DHandle } from "../components/bots/live2dMount.ts";
import {
  applyPetSignal,
  INITIAL_PET_MOTION,
  petCue,
  petDrawRate,
  petFrame,
  settlePetMotion,
  type PetMotionState,
} from "./petMotion.ts";

/**
 * The desktop pet window: one Live2D figure, a status bubble and a badge. It
 * draws what the main window sends and nothing else: no router, no app state,
 * no server connection besides fetching the model.
 */

/** A pointer that moves less than this before letting go is a click, not a drag. */
const CLICK_SLOP_PX = 4;
/** The figure's box is grown by this much for the hover test. */
const HIT_SLOP_PX = 8;
/** A status bubble for a calm state fades after this long; hovering brings it back. */
const BUBBLE_FADE_MS = 4_000;

const bridge = window.petBridge;
const stage = document.getElementById("pet-stage") as HTMLDivElement;
const bubble = document.getElementById("pet-bubble") as HTMLDivElement;
const badge = document.getElementById("pet-badge") as HTMLDivElement;
const fallback = document.getElementById("pet-fallback") as HTMLDivElement;
const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

let signal: DesktopPetSignal | null = null;
let visible = false;
let machine: PetMotionState = INITIAL_PET_MOTION;
let handle: Live2DHandle | null = null;
let mountedKey: string | null = null;
let mountGeneration = 0;
let interactive = false;
let hovering = false;
let bubbleTimer: ReturnType<typeof setTimeout> | null = null;
let lastCue: string | null = null;
let settleTimer: ReturnType<typeof setTimeout> | null = null;
let rateTimer: ReturnType<typeof setTimeout> | null = null;

const reducedMotion = () => reducedMotionQuery.matches;

function setInteractive(next: boolean) {
  if (next === interactive) return;
  interactive = next;
  bridge?.setInteractive(next);
}

function overFigure(x: number, y: number): boolean {
  const bounds = handle?.figureBounds() ?? null;
  const box =
    bounds ??
    (fallback.hidden
      ? null
      : (() => {
          const rect = fallback.getBoundingClientRect();
          return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        })());
  if (box === null) return false;
  return (
    x >= box.x - HIT_SLOP_PX &&
    x <= box.x + box.width + HIT_SLOP_PX &&
    y >= box.y - HIT_SLOP_PX &&
    y <= box.y + box.height + HIT_SLOP_PX
  );
}

function showBubble() {
  if (signal === null) return;
  // A resting pet says nothing unless you hover over it.
  if (signal.state === "idle" && !hovering) {
    bubble.classList.remove("shown");
    return;
  }
  bubble.textContent = signal.status;
  bubble.dataset.state = signal.state;
  bubble.classList.add("shown");
  if (bubbleTimer !== null) clearTimeout(bubbleTimer);
  bubbleTimer = null;
  // A question, a failure or a finished turn keeps its bubble until you deal with it.
  if (signal.state !== "working" || hovering) return;
  bubbleTimer = setTimeout(() => {
    bubble.classList.remove("shown");
    bubbleTimer = null;
  }, BUBBLE_FADE_MS);
}

function applyCue() {
  const canWave = handle?.motionGroups.includes("Wave") ?? false;
  const cue = petCue(machine, { canWave, reducedMotion: reducedMotion() });
  const key = `${machine.state}:${machine.oneShot?.kind ?? ""}:${machine.oneShot?.startedAt ?? ""}`;
  if (key === lastCue) return;
  lastCue = key;
  handle?.setExpression(cue.expression);
  for (const motion of cue.motions) void handle?.playMotion(motion);
  document.body.dataset.petState = machine.state;
  document.body.dataset.petShot = machine.oneShot?.kind ?? "";
}

/** Draws only as fast as the current state needs, and stops when nothing moves. */
function applyDrawRate() {
  if (rateTimer !== null) clearTimeout(rateTimer);
  rateTimer = null;
  const now = performance.now();
  const rate = petDrawRate(machine, now, { visible, reducedMotion: reducedMotion() });
  if (handle !== null) {
    if (rate === 0) handle.setPaused(true);
    else {
      handle.setMaxFps(rate);
      handle.setPaused(false);
    }
  }
  if (rate > 0 && visible) {
    // Check again when a calm state should slow down or stop.
    rateTimer = setTimeout(applyDrawRate, 2_000);
  }
}

function scheduleSettle() {
  if (settleTimer !== null) clearTimeout(settleTimer);
  settleTimer = null;
  if (machine.oneShot === null) return;
  settleTimer = setTimeout(() => {
    machine = settlePetMotion(machine, performance.now());
    applyCue();
    applyDrawRate();
    scheduleSettle();
  }, 100);
}

async function mountFigure(next: DesktopPetSignal) {
  const key = `${next.botHandle}:${next.modelUrl ?? ""}`;
  if (key === mountedKey) return;
  mountedKey = key;
  const generation = ++mountGeneration;
  handle?.destroy();
  handle = null;
  lastCue = null;
  const colour = BOT_COLORS.find((candidate) => candidate.id === next.color) ?? BOT_COLORS[7];
  fallback.style.setProperty("--pet-color", colour.fill);
  fallback.style.color = colour.eye;
  fallback.textContent = next.botName.slice(0, 1).toUpperCase();
  fallback.hidden = false;
  if (next.modelUrl === null) return;
  const token = next.authenticated ? await bridge?.getAssetAuth() : null;
  const fetchAsset = next.authenticated
    ? (url: string) =>
        fetch(url, {
          headers: token ? { authorization: `Bearer ${token}` } : {},
          credentials: "omit",
        })
    : undefined;
  const mounted = await mountLive2D({
    container: stage,
    modelUrl: next.modelUrl,
    coreScriptUrl: next.coreScriptUrl,
    maxFps: 24,
    framing: "full",
    fetchCoreScript: fetchAsset,
    fetchModelFile: fetchAsset,
  });
  if (generation !== mountGeneration) {
    mounted?.destroy();
    return;
  }
  if (mounted === null) return;
  handle = mounted;
  fallback.hidden = true;
  handle.setProceduralSource(() => petFrame(machine, performance.now(), reducedMotion()));
  applyCue();
  applyDrawRate();
}

function onState(state: DesktopPetPageState) {
  visible = state.visible;
  const next = state.signal;
  if (next === null) {
    signal = null;
    applyDrawRate();
    return;
  }
  const changed = signal?.state !== next.state || signal?.status !== next.status;
  signal = next;
  machine = applyPetSignal(machine, next, performance.now());
  stage.setAttribute("aria-label", next.botName);
  // The window title names the bot and its state, for assistive tech and window lists.
  document.title = `${next.botName}: ${next.status}`;
  badge.textContent = next.others > 0 ? `+${next.others}` : "";
  badge.hidden = next.others === 0;
  void mountFigure(next);
  applyCue();
  applyDrawRate();
  scheduleSettle();
  if (changed || machine.oneShot !== null) showBubble();
}

let press: { x: number; y: number; dragging: boolean } | null = null;
let movePending = false;

document.addEventListener("pointermove", (event) => {
  if (press !== null) {
    if (
      !press.dragging &&
      Math.hypot(event.screenX - press.x, event.screenY - press.y) >= CLICK_SLOP_PX
    ) {
      press.dragging = true;
      bridge?.dragStart();
    }
    if (press.dragging && !movePending) {
      movePending = true;
      requestAnimationFrame(() => {
        movePending = false;
        bridge?.dragMove();
      });
    }
    return;
  }
  const over = overFigure(event.clientX, event.clientY);
  setInteractive(over);
  if (over !== hovering) {
    hovering = over;
    showBubble();
  }
});

document.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || !overFigure(event.clientX, event.clientY)) return;
  press = { x: event.screenX, y: event.screenY, dragging: false };
  document.documentElement.setPointerCapture(event.pointerId);
});

document.addEventListener("pointerup", (event) => {
  if (press === null) return;
  const wasDragging = press.dragging;
  press = null;
  if (document.documentElement.hasPointerCapture(event.pointerId)) {
    document.documentElement.releasePointerCapture(event.pointerId);
  }
  if (wasDragging) bridge?.dragEnd();
  else bridge?.open();
});

document.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  if (overFigure(event.clientX, event.clientY)) bridge?.menu();
});

document.addEventListener("pointerleave", () => {
  if (press !== null) return;
  hovering = false;
  setInteractive(false);
});

reducedMotionQuery.addEventListener("change", () => {
  lastCue = null;
  applyCue();
  applyDrawRate();
});

bridge?.onState(onState);
bridge?.ready();
