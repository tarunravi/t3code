import * as NodeEvents from "node:events";

import type { DesktopPetSignal } from "@t3tools/contracts";
import type * as Electron from "electron";
import { describe, expect, it, vi } from "vite-plus/test";

import { PET_OPEN_THREAD_CHANNEL, PET_STATE_CHANNEL } from "../ipc/channels.ts";
import { DesktopPet } from "./DesktopPet.ts";
import {
  clampPetPosition,
  EMPTY_PET_POSITIONS,
  parsePetAction,
  parsePetPositions,
  PET_WINDOW_SIZE,
  petWindowOptions,
  petWindowVisible,
  rememberPetPosition,
  resolvePetPosition,
  type PetDisplay,
} from "./DesktopPet.logic.ts";

const left: PetDisplay = { id: 1, workArea: { x: 0, y: 25, width: 1440, height: 850 } };
const right: PetDisplay = { id: 2, workArea: { x: 1440, y: 0, width: 1920, height: 1040 } };
const main = { exists: true, minimized: false, visible: true, focused: true };

describe("petWindowVisible", () => {
  it("shows while T3 is minimized, hidden or behind another app", () => {
    const signal = { viewing: true };
    expect(petWindowVisible({ signal, tuckedAway: false, main })).toBe(false);
    expect(
      petWindowVisible({ signal, tuckedAway: false, main: { ...main, minimized: true } }),
    ).toBe(true);
    expect(petWindowVisible({ signal, tuckedAway: false, main: { ...main, visible: false } })).toBe(
      true,
    );
    expect(petWindowVisible({ signal, tuckedAway: false, main: { ...main, focused: false } })).toBe(
      true,
    );
  });

  it("shows in front only while another thread is open", () => {
    expect(petWindowVisible({ signal: { viewing: false }, tuckedAway: false, main })).toBe(true);
    expect(petWindowVisible({ signal: { viewing: true }, tuckedAway: false, main })).toBe(false);
  });

  it("stays hidden without a bot, when tucked away, or without a main window", () => {
    const away = { ...main, minimized: true };
    expect(petWindowVisible({ signal: null, tuckedAway: false, main: away })).toBe(false);
    expect(petWindowVisible({ signal: { viewing: false }, tuckedAway: true, main: away })).toBe(
      false,
    );
    expect(
      petWindowVisible({
        signal: { viewing: false },
        tuckedAway: false,
        main: { ...away, exists: false },
      }),
    ).toBe(false);
  });
});

describe("pet position", () => {
  it("starts bottom right of the primary work area and stays on screen", () => {
    const position = resolvePetPosition(EMPTY_PET_POSITIONS, [left, right], left);
    expect(position).toEqual({
      x: 1440 - PET_WINDOW_SIZE.width - 24,
      y: 25 + 850 - PET_WINDOW_SIZE.height - 24,
    });
  });

  it("remembers a spot per display and returns to the last display", () => {
    const saved = rememberPetPosition(EMPTY_PET_POSITIONS, { x: 2000, y: 300 }, [left, right]);
    expect(saved.lastDisplayId).toBe(2);
    expect(resolvePetPosition(saved, [left, right], left)).toEqual({ x: 2000, y: 300 });
    // The external display is gone: back to the primary one.
    expect(resolvePetPosition(saved, [left], left).x).toBeLessThan(1440);
  });

  it("clamps a spot that hangs off its display", () => {
    expect(clampPetPosition({ x: 1400, y: 840 }, PET_WINDOW_SIZE, [left])).toEqual({
      x: 1440 - PET_WINDOW_SIZE.width,
      y: 25 + 850 - PET_WINDOW_SIZE.height,
    });
  });

  it("ignores malformed saved positions", () => {
    expect(parsePetPositions("nope")).toEqual(EMPTY_PET_POSITIONS);
    expect(
      parsePetPositions({ lastDisplayId: 2, byDisplay: { 2: { x: "a" }, 1: { x: 1, y: 2 } } }),
    ).toEqual({ lastDisplayId: 2, byDisplay: { 1: { x: 1, y: 2 } } });
  });
});

describe("petWindowOptions", () => {
  it("is a transparent, unfocusable, always-on-top macOS panel", () => {
    const options = petWindowOptions({
      platform: "darwin",
      preload: "/app/pet-preload.cjs",
      position: { x: 10, y: 20 },
      title: "Desktop pet",
    });
    expect(options).toMatchObject({
      frame: false,
      transparent: true,
      hasShadow: false,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      type: "panel",
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    expect(
      petWindowOptions({ platform: "linux", preload: "", position: { x: 0, y: 0 }, title: "" }),
    ).not.toHaveProperty("type");
  });

  it("accepts only the pet's own actions", () => {
    expect(parsePetAction({ type: "open" })).toEqual({ type: "open" });
    expect(parsePetAction({ type: "interactive", value: true })).toEqual({
      type: "interactive",
      value: true,
    });
    expect(parsePetAction({ type: "interactive", value: "yes" })).toBeNull();
    expect(parsePetAction({ type: "quit" })).toBeNull();
    expect(parsePetAction(null)).toBeNull();
  });
});

let nextWebContentsId = 1;

class FakeWindow extends NodeEvents.EventEmitter {
  destroyed = false;
  visibleNow = false;
  minimized = false;
  focused = true;
  position: [number, number] = [0, 0];
  readonly sent: Array<[string, unknown]> = [];
  readonly webContents = Object.assign(new NodeEvents.EventEmitter(), {
    id: nextWebContentsId++,
    send: (channel: string, payload: unknown) => this.sent.push([channel, payload]),
    setWindowOpenHandler: vi.fn(),
  });
  isDestroyed = () => this.destroyed;
  destroy = () => {
    this.destroyed = true;
    this.emit("closed");
  };
  isVisible = () => this.visibleNow;
  isMinimized = () => this.minimized;
  isFocused = () => this.focused;
  showInactive = vi.fn(() => {
    this.visibleNow = true;
  });
  show = vi.fn();
  focus = vi.fn();
  hide = vi.fn(() => {
    this.visibleNow = false;
  });
  setIgnoreMouseEvents = vi.fn();
  setAlwaysOnTop = vi.fn();
  setVisibleOnAllWorkspaces = vi.fn();
  getPosition = () => this.position;
  setPosition = (x: number, y: number) => {
    this.position = [x, y];
  };
  loadURL = vi.fn(async () => {});
}

const signal: DesktopPetSignal = {
  botHandle: "lumi",
  botName: "Lumi",
  modelUrl: "http://127.0.0.1:1/api/bots/lumi/avatar/model/model3.json",
  coreScriptUrl: "http://127.0.0.1:1/api/bots/lumi/avatar/live2dcubismcore.min.js",
  authenticated: true,
  shape: "star",
  color: "pink",
  environmentId: "env",
  threadId: "thread-lumi",
  state: "working",
  event: null,
  status: "Working",
  others: 0,
  viewing: false,
};

function makePet() {
  const created: FakeWindow[] = [];
  const createWindow = vi.fn(async () => {
    const window = new FakeWindow();
    created.push(window);
    return window as unknown as Electron.BrowserWindow;
  });
  const revealMain = vi.fn(async () => {});
  const pet = new DesktopPet({
    platform: "darwin",
    preloadPath: "/app/pet-preload.cjs",
    pageUrl: "t3code://app/pet.html",
    title: "Desktop pet",
    createWindow,
    revealMain,
    displays: () => ({ all: [left], primary: left }),
    cursor: () => ({ x: 0, y: 0 }),
    loadPositions: async () => EMPTY_PET_POSITIONS,
    savePositions: vi.fn(),
    popupMenu: vi.fn(),
  });
  return { pet, created, createWindow, revealMain };
}

/** Lets the window's async creation (positions, create, load) run to the end. */
async function flush() {
  for (let step = 0; step < 20; step += 1) await Promise.resolve();
}

describe("DesktopPet", () => {
  it("creates nothing until a pet bot needs showing", async () => {
    const { pet, createWindow } = makePet();
    const mainWindow = new FakeWindow();
    mainWindow.visibleNow = true;
    pet.setSignal(null, mainWindow as unknown as Electron.BrowserWindow);
    pet.setSignal({ ...signal, viewing: true }, mainWindow as unknown as Electron.BrowserWindow);
    await flush();
    expect(createWindow).not.toHaveBeenCalled();
  });

  it("appears without focus when T3 is minimized and steps aside when it is back on the bot", async () => {
    const { pet, created } = makePet();
    const mainWindow = new FakeWindow();
    mainWindow.visibleNow = true;
    const asMain = mainWindow as unknown as Electron.BrowserWindow;
    pet.setSignal({ ...signal, viewing: true }, asMain);
    mainWindow.minimized = true;
    mainWindow.emit("minimize");
    await flush();
    const window = created[0]!;
    expect(window.showInactive).toHaveBeenCalled();
    expect(window.show).not.toHaveBeenCalled();
    expect(window.focus).not.toHaveBeenCalled();
    expect(window.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true });
    expect(pet.isShown).toBe(true);

    mainWindow.minimized = false;
    mainWindow.emit("restore");
    await flush();
    expect(window.hide).toHaveBeenCalled();
    expect(pet.isShown).toBe(false);
  });

  it("goes away with the main window, so closing and quitting behave as before", async () => {
    const { pet, created } = makePet();
    const mainWindow = new FakeWindow();
    mainWindow.visibleNow = true;
    pet.setSignal(signal, mainWindow as unknown as Electron.BrowserWindow);
    await flush();
    expect(created[0]!.destroyed).toBe(false);
    mainWindow.emit("closed");
    expect(created[0]!.destroyed).toBe(true);
    expect(pet.webContentsId).toBeNull();
  });

  it("opens the bot's thread in the main window on click, and ignores other senders", async () => {
    const { pet, created, revealMain } = makePet();
    const mainWindow = new FakeWindow();
    mainWindow.visibleNow = true;
    pet.setSignal(signal, mainWindow as unknown as Electron.BrowserWindow);
    await flush();
    const window = created[0]!;
    pet.handleAction(window.webContents.id + 1, { type: "open" });
    expect(revealMain).not.toHaveBeenCalled();
    pet.handleAction(window.webContents.id, { type: "ready" });
    expect(window.sent.at(-1)?.[0]).toBe(PET_STATE_CHANNEL);
    pet.handleAction(window.webContents.id, { type: "open" });
    await flush();
    expect(revealMain).toHaveBeenCalledWith(mainWindow);
    expect(mainWindow.sent).toContainEqual([
      PET_OPEN_THREAD_CHANNEL,
      { environmentId: "env", threadId: "thread-lumi" },
    ]);
  });

  it("passes clicks through outside the figure", async () => {
    const { pet, created } = makePet();
    const mainWindow = new FakeWindow();
    mainWindow.visibleNow = true;
    pet.setSignal(signal, mainWindow as unknown as Electron.BrowserWindow);
    await flush();
    const window = created[0]!;
    pet.handleAction(window.webContents.id, { type: "interactive", value: true });
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
    pet.handleAction(window.webContents.id, { type: "interactive", value: false });
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true });
  });
});
