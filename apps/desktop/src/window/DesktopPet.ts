// @effect-diagnostics globalTimers:off -- The hidden pet window is released after a quiet spell.
import type * as Electron from "electron";
import type { DesktopPetSignal } from "@t3tools/contracts";

import { PET_OPEN_THREAD_CHANNEL, PET_STATE_CHANNEL } from "../ipc/channels.ts";
import {
  clampPetPosition,
  EMPTY_PET_POSITIONS,
  parsePetAction,
  PET_WINDOW_SIZE,
  petWindowOptions,
  petWindowVisible,
  rememberPetPosition,
  resolvePetPosition,
  type PetDisplay,
  type PetPoint,
  type PetPositions,
} from "./DesktopPet.logic.ts";

/** A hidden pet window is kept this long, so a minimize and restore never reloads the model. */
const RELEASE_HIDDEN_AFTER_MS = 10 * 60_000;

/** What the pet page receives on its state channel. */
export interface PetPageState {
  readonly signal: DesktopPetSignal | null;
  readonly visible: boolean;
}

export interface DesktopPetDependencies {
  readonly platform: NodeJS.Platform;
  readonly preloadPath: string;
  /** `pet.html` on the app's own scheme, so it gets the app's CSP. */
  readonly pageUrl: string;
  /** Creates the window as auxiliary, so it is never taken for the main window. */
  readonly createWindow: (
    options: Electron.BrowserWindowConstructorOptions,
  ) => Promise<Electron.BrowserWindow>;
  /** Restores, shows and focuses the main window. */
  readonly revealMain: (window: Electron.BrowserWindow) => Promise<void>;
  readonly displays: () => { readonly all: readonly PetDisplay[]; readonly primary: PetDisplay };
  readonly cursor: () => PetPoint;
  readonly loadPositions: () => Promise<PetPositions>;
  readonly savePositions: (positions: PetPositions) => void;
  /** Shows the pet's right-click menu. */
  readonly popupMenu: (
    window: Electron.BrowserWindow,
    items: { readonly open: () => void; readonly hide: () => void; readonly botName: string },
  ) => void;
  readonly title: string;
}

/**
 * The desktop pet's one window. The main renderer sends the pet signal; this
 * decides when the pet shows from that and the main window's state, and relays
 * clicks back. The window is auxiliary and goes away with the main window, so
 * quitting, closing and the Dock behave as if it did not exist.
 */
export class DesktopPet {
  private window: Electron.BrowserWindow | null = null;
  private creating: Promise<Electron.BrowserWindow | null> | null = null;
  private loaded = false;
  private signal: DesktopPetSignal | null = null;
  private main: Electron.BrowserWindow | null = null;
  private readonly watchedMains = new WeakSet<Electron.BrowserWindow>();
  private tuckedAway = false;
  private shown = false;
  private drag: { readonly cursor: PetPoint; readonly window: PetPoint } | null = null;
  private positions: PetPositions | null = null;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private readonly deps: DesktopPetDependencies;

  constructor(deps: DesktopPetDependencies) {
    this.deps = deps;
  }

  /** The pet window's webContents id, so its IPC can be told apart from any other sender. */
  get webContentsId(): number | null {
    return this.window === null || this.window.isDestroyed() ? null : this.window.webContents.id;
  }

  get isShown(): boolean {
    return this.shown;
  }

  setSignal(signal: DesktopPetSignal | null, main: Electron.BrowserWindow | null): void {
    if (this.disposed) return;
    if (main !== null && main !== this.main) this.watchMain(main);
    // Opening the bot's chat in front brings a tucked-away pet back for next time.
    if (signal?.viewing === true && this.main?.isFocused() === true) this.tuckedAway = false;
    this.signal = signal;
    this.sync();
  }

  /** A message from the pet page. Anything not from the pet window is ignored. */
  handleAction(senderId: number, raw: unknown): void {
    if (senderId !== this.webContentsId) return;
    const action = parsePetAction(raw);
    const window = this.window;
    if (action === null || window === null || window.isDestroyed()) return;
    switch (action.type) {
      case "ready":
        this.loaded = true;
        this.sendState();
        return;
      case "interactive":
        // Outside the figure, clicks fall through to whatever is underneath.
        if (action.value) window.setIgnoreMouseEvents(false);
        else window.setIgnoreMouseEvents(true, { forward: true });
        return;
      case "drag-start": {
        const [x = 0, y = 0] = window.getPosition();
        this.drag = { cursor: this.deps.cursor(), window: { x, y } };
        return;
      }
      case "drag-move": {
        if (this.drag === null) return;
        const cursor = this.deps.cursor();
        window.setPosition(
          Math.round(this.drag.window.x + cursor.x - this.drag.cursor.x),
          Math.round(this.drag.window.y + cursor.y - this.drag.cursor.y),
        );
        return;
      }
      case "drag-end": {
        if (this.drag === null) return;
        this.drag = null;
        const [x = 0, y = 0] = window.getPosition();
        const { all } = this.deps.displays();
        const clamped = clampPetPosition({ x, y }, PET_WINDOW_SIZE, all);
        window.setPosition(clamped.x, clamped.y);
        this.positions = rememberPetPosition(this.positions ?? EMPTY_PET_POSITIONS, clamped, all);
        this.deps.savePositions(this.positions);
        return;
      }
      case "open":
        this.open();
        return;
      case "menu":
        this.deps.popupMenu(window, {
          botName: this.signal?.botName ?? "",
          open: () => this.open(),
          hide: () => this.tuckAway(),
        });
        return;
    }
  }

  /** Re-checks the spot after displays change, so the pet never sits off screen. */
  refitToDisplays(): void {
    const window = this.window;
    if (window === null || window.isDestroyed()) return;
    const [x = 0, y = 0] = window.getPosition();
    const clamped = clampPetPosition({ x, y }, PET_WINDOW_SIZE, this.deps.displays().all);
    if (clamped.x !== x || clamped.y !== y) window.setPosition(clamped.x, clamped.y);
  }

  dispose(): void {
    this.disposed = true;
    this.signal = null;
    this.destroyWindow();
  }

  private async loadPositions(): Promise<PetPositions> {
    if (this.positions === null) {
      try {
        this.positions = await this.deps.loadPositions();
      } catch {
        this.positions = EMPTY_PET_POSITIONS;
      }
    }
    return this.positions;
  }

  private tuckAway(): void {
    this.tuckedAway = true;
    this.sync();
  }

  private open(): void {
    const main = this.main;
    const signal = this.signal;
    if (main === null || main.isDestroyed() || signal === null) return;
    void this.deps.revealMain(main).finally(() => {
      if (main.isDestroyed()) return;
      main.webContents.send(PET_OPEN_THREAD_CHANNEL, {
        environmentId: signal.environmentId,
        threadId: signal.threadId,
      });
    });
  }

  private watchMain(main: Electron.BrowserWindow): void {
    this.main = main;
    if (this.watchedMains.has(main)) return;
    this.watchedMains.add(main);
    const sync = () => {
      if (this.main === main) this.sync();
    };
    for (const event of ["minimize", "restore", "hide", "show", "focus", "blur"] as const) {
      main.on(event as "show", sync);
    }
    // The pet must not outlive the main window: on Windows and Linux an open pet would stop
    // `window-all-closed` from quitting, and with no renderer there is nothing to show.
    main.once("closed", () => {
      if (this.main !== main) return;
      this.main = null;
      this.signal = null;
      this.destroyWindow();
    });
  }

  private mainState() {
    const main = this.main;
    if (main === null || main.isDestroyed()) {
      return { exists: false, minimized: false, visible: false, focused: false };
    }
    return {
      exists: true,
      minimized: main.isMinimized(),
      visible: main.isVisible(),
      focused: main.isFocused(),
    };
  }

  private sync(): void {
    const visible = petWindowVisible({
      signal: this.signal,
      tuckedAway: this.tuckedAway,
      main: this.mainState(),
    });
    if (visible) {
      this.cancelRelease();
      void this.ensureWindow().then((window) => {
        if (window === null || this.disposed) return;
        // Visibility may have changed while the window loaded.
        const stillVisible = petWindowVisible({
          signal: this.signal,
          tuckedAway: this.tuckedAway,
          main: this.mainState(),
        });
        this.sendState(stillVisible);
        if (stillVisible) this.showWindow(window);
        else this.hideWindow();
      });
      return;
    }
    this.hideWindow();
    this.sendState(false);
    this.scheduleRelease();
  }

  private showWindow(window: Electron.BrowserWindow): void {
    if (window.isDestroyed()) return;
    if (!window.isVisible()) {
      // Never take focus or bring T3 forward; re-arm click-through, which a show can reset.
      window.showInactive();
      window.setIgnoreMouseEvents(true, { forward: true });
    }
    this.shown = true;
  }

  private hideWindow(): void {
    this.shown = false;
    const window = this.window;
    if (window !== null && !window.isDestroyed() && window.isVisible()) window.hide();
  }

  private sendState(visible = this.shown): void {
    const window = this.window;
    if (window === null || window.isDestroyed() || !this.loaded) return;
    const state: PetPageState = { signal: this.signal, visible };
    window.webContents.send(PET_STATE_CHANNEL, state);
  }

  private ensureWindow(): Promise<Electron.BrowserWindow | null> {
    if (this.window !== null && !this.window.isDestroyed()) return Promise.resolve(this.window);
    this.creating ??= this.createWindow().finally(() => {
      this.creating = null;
    });
    return this.creating;
  }

  private async createWindow(): Promise<Electron.BrowserWindow | null> {
    const { all, primary } = this.deps.displays();
    const position = resolvePetPosition(await this.loadPositions(), all, primary);
    const window = await this.deps.createWindow(
      petWindowOptions({
        platform: this.deps.platform,
        preload: this.deps.preloadPath,
        position,
        title: this.deps.title,
      }),
    );
    if (this.disposed) {
      window.destroy();
      return null;
    }
    this.window = window;
    this.loaded = false;
    window.setAlwaysOnTop(true, this.deps.platform === "darwin" ? "floating" : "normal");
    if (this.deps.platform === "darwin") {
      window.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        // Electron's temporary UIElement transformation would remove the app from the Dock.
        skipTransformProcessType: true,
      });
    }
    window.setIgnoreMouseEvents(true, { forward: true });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.once("closed", () => {
      if (this.window === window) {
        this.window = null;
        this.loaded = false;
        this.shown = false;
      }
    });
    try {
      await window.loadURL(this.deps.pageUrl);
    } catch {
      if (!window.isDestroyed()) window.destroy();
      return null;
    }
    return window.isDestroyed() ? null : window;
  }

  private scheduleRelease(): void {
    if (this.releaseTimer !== null || this.window === null) return;
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      if (!this.shown) this.destroyWindow();
    }, RELEASE_HIDDEN_AFTER_MS);
  }

  private cancelRelease(): void {
    if (this.releaseTimer === null) return;
    clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
  }

  private destroyWindow(): void {
    this.cancelRelease();
    this.shown = false;
    this.drag = null;
    const window = this.window;
    this.window = null;
    this.loaded = false;
    if (window !== null && !window.isDestroyed()) window.destroy();
  }
}
