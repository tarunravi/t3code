import type * as Electron from "electron";

/** The pet window's size: the figure plus headroom for a jump and a status bubble. */
export const PET_WINDOW_SIZE = { width: 200, height: 260 } as const;
/** Gap from the work area's edges (above the Dock or taskbar) for the default spot. */
const PET_MARGIN = 24;

export interface PetPoint {
  readonly x: number;
  readonly y: number;
}

export interface PetRect extends PetPoint {
  readonly width: number;
  readonly height: number;
}

export interface PetDisplay {
  readonly id: number;
  readonly workArea: PetRect;
}

/** What the main window is doing, as far as the pet cares. */
export interface PetMainWindowState {
  readonly exists: boolean;
  readonly minimized: boolean;
  readonly visible: boolean;
  readonly focused: boolean;
}

/**
 * Whether the pet shows. It needs a bot to show and not to be tucked away. It
 * shows while T3 is minimized, hidden or behind another app, and while T3 is in
 * front on something other than the pet bot's chat. It steps aside when you are
 * looking at that bot.
 */
export function petWindowVisible(input: {
  readonly signal: { readonly viewing: boolean } | null;
  readonly tuckedAway: boolean;
  readonly main: PetMainWindowState;
}): boolean {
  const { signal, main } = input;
  if (signal === null || input.tuckedAway || !main.exists) return false;
  if (main.minimized || !main.visible || !main.focused) return true;
  return !signal.viewing;
}

function overlap(a: PetRect, b: PetRect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

function distanceToCentre(rect: PetRect, point: PetPoint): number {
  return Math.hypot(rect.x + rect.width / 2 - point.x, rect.y + rect.height / 2 - point.y);
}

/** The display the pet is mostly on, or the nearest one when it is off every screen. */
function petDisplayFor(bounds: PetRect, displays: readonly PetDisplay[]): PetDisplay | null {
  let best: PetDisplay | null = null;
  let bestOverlap = 0;
  for (const display of displays) {
    const area = overlap(bounds, display.workArea);
    if (area > bestOverlap) {
      best = display;
      bestOverlap = area;
    }
  }
  if (best !== null) return best;
  const centre = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  let nearest: PetDisplay | null = null;
  for (const display of displays) {
    if (
      nearest === null ||
      distanceToCentre(display.workArea, centre) < distanceToCentre(nearest.workArea, centre)
    ) {
      nearest = display;
    }
  }
  return nearest;
}

/** Keeps the whole pet inside its display's work area. */
export function clampPetPosition(
  position: PetPoint,
  size: { readonly width: number; readonly height: number },
  displays: readonly PetDisplay[],
): PetPoint {
  const display = petDisplayFor({ ...position, ...size }, displays);
  if (display === null) return position;
  const area = display.workArea;
  return {
    x: Math.round(Math.min(Math.max(position.x, area.x), area.x + area.width - size.width)),
    y: Math.round(Math.min(Math.max(position.y, area.y), area.y + area.height - size.height)),
  };
}

/** Bottom right of a work area, clear of the Dock or taskbar. */
function defaultPetPosition(
  workArea: PetRect,
  size: { readonly width: number; readonly height: number },
): PetPoint {
  return {
    x: Math.round(workArea.x + workArea.width - size.width - PET_MARGIN),
    y: Math.round(workArea.y + workArea.height - size.height - PET_MARGIN),
  };
}

/** Saved pet spots: one per display, and the display it was last on. */
export interface PetPositions {
  readonly lastDisplayId: number | null;
  readonly byDisplay: Readonly<Record<string, PetPoint>>;
}

export const EMPTY_PET_POSITIONS: PetPositions = { lastDisplayId: null, byDisplay: {} };

/** Reads saved positions, ignoring anything malformed. */
export function parsePetPositions(raw: unknown): PetPositions {
  if (typeof raw !== "object" || raw === null) return EMPTY_PET_POSITIONS;
  const record = raw as { lastDisplayId?: unknown; byDisplay?: unknown };
  const byDisplay: Record<string, PetPoint> = {};
  if (typeof record.byDisplay === "object" && record.byDisplay !== null) {
    for (const [id, value] of Object.entries(record.byDisplay as Record<string, unknown>)) {
      const point = value as { x?: unknown; y?: unknown } | null;
      if (typeof point?.x === "number" && typeof point.y === "number") {
        if (Number.isFinite(point.x) && Number.isFinite(point.y)) {
          byDisplay[id] = { x: point.x, y: point.y };
        }
      }
    }
  }
  return {
    lastDisplayId: typeof record.lastDisplayId === "number" ? record.lastDisplayId : null,
    byDisplay,
  };
}

/**
 * Where the pet appears: its spot on the display it was last on, else on the
 * primary display, else that display's bottom right. Always inside a work area.
 */
export function resolvePetPosition(
  positions: PetPositions,
  displays: readonly PetDisplay[],
  primary: PetDisplay,
  size: { readonly width: number; readonly height: number } = PET_WINDOW_SIZE,
): PetPoint {
  const last = displays.find((display) => display.id === positions.lastDisplayId);
  const display = last ?? primary;
  const saved = positions.byDisplay[String(display.id)];
  return clampPetPosition(saved ?? defaultPetPosition(display.workArea, size), size, displays);
}

/** Records the pet's spot on the display it now sits on. */
export function rememberPetPosition(
  positions: PetPositions,
  position: PetPoint,
  displays: readonly PetDisplay[],
  size: { readonly width: number; readonly height: number } = PET_WINDOW_SIZE,
): PetPositions {
  const display = petDisplayFor({ ...position, ...size }, displays);
  if (display === null) return positions;
  return {
    lastDisplayId: display.id,
    byDisplay: { ...positions.byDisplay, [String(display.id)]: position },
  };
}

/**
 * The pet's BrowserWindow: transparent, frameless, never focused, above other
 * apps and on every Space. A macOS panel does not activate the app when it shows.
 */
export function petWindowOptions(input: {
  readonly platform: NodeJS.Platform;
  readonly preload: string;
  readonly position: PetPoint;
  readonly title: string;
}): Electron.BrowserWindowConstructorOptions {
  return {
    ...PET_WINDOW_SIZE,
    x: input.position.x,
    y: input.position.y,
    title: input.title,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    roundedCorners: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    acceptFirstMouse: true,
    ...(input.platform === "darwin" ? { type: "panel" as const } : {}),
    webPreferences: {
      preload: input.preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // A hidden pet stops drawing.
      backgroundThrottling: true,
    },
  };
}

export type PetAction =
  | { readonly type: "ready" }
  | { readonly type: "interactive"; readonly value: boolean }
  | { readonly type: "drag-start" }
  | { readonly type: "drag-move" }
  | { readonly type: "drag-end" }
  | { readonly type: "open" }
  | { readonly type: "menu" };

/** Validates a message from the pet page; anything else is dropped. */
export function parsePetAction(raw: unknown): PetAction | null {
  if (typeof raw !== "object" || raw === null) return null;
  const action = raw as { type?: unknown; value?: unknown };
  switch (action.type) {
    case "ready":
    case "drag-start":
    case "drag-move":
    case "drag-end":
    case "open":
    case "menu":
      return { type: action.type };
    case "interactive":
      return typeof action.value === "boolean"
        ? { type: "interactive", value: action.value }
        : null;
    default:
      return null;
  }
}
