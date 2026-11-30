import { DesktopPetSignalSchema } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopLocalEnvironmentAuth from "../../backend/DesktopLocalEnvironmentAuth.ts";
import { getDesktopUrl } from "../../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { m } from "../../i18n/messages.ts";
import { DesktopPet } from "../../window/DesktopPet.ts";
import {
  EMPTY_PET_POSITIONS,
  parsePetPositions,
  type PetDisplay,
} from "../../window/DesktopPet.logic.ts";
import { PET_ACTION_CHANNEL, PET_GET_AUTH_CHANNEL, PET_SET_SIGNAL_CHANNEL } from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const toPetDisplay = (display: Electron.Display): PetDisplay => ({
  id: display.id,
  workArea: display.workArea,
});

/**
 * The desktop pet: the main window sends the pet signal, the pet window draws
 * it. The pet window's own messages arrive on raw channels checked against its
 * webContents, since the app's IPC only trusts the main window.
 */
export const installDesktopPet = Effect.fn("desktop.ipc.installDesktopPet")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const localAuth = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const runFork = Effect.runForkWith(context);
  const positionsPath = path.join(Electron.app.getPath("userData"), "pet-position.json");

  const pet = new DesktopPet({
    platform: environment.platform,
    preloadPath: path.join(environment.dirname, "pet-preload.cjs"),
    pageUrl: new URL("pet.html", getDesktopUrl(environment.isDevelopment)).href,
    title: m(msg("Desktop pet")),
    createWindow: (options) =>
      runPromise(electronWindow.create(options, { auxiliary: true }).pipe(Effect.orDie)),
    revealMain: (window) => runPromise(electronWindow.reveal(window)),
    displays: () => ({
      all: Electron.screen.getAllDisplays().map(toPetDisplay),
      primary: toPetDisplay(Electron.screen.getPrimaryDisplay()),
    }),
    cursor: () => Electron.screen.getCursorScreenPoint(),
    loadPositions: () =>
      runPromise(
        fs.readFileString(positionsPath).pipe(
          Effect.map((text) => parsePetPositions(JSON.parse(text))),
          Effect.orElseSucceed(() => EMPTY_PET_POSITIONS),
        ),
      ),
    savePositions: (positions) => {
      runFork(
        fs
          .writeFileString(positionsPath, JSON.stringify(positions))
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not save the desktop pet's position", error),
            ),
          ),
      );
    },
    popupMenu: (window, items) => {
      Electron.Menu.buildFromTemplate([
        {
          label:
            items.botName === "" ? m(msg("Open")) : m(msg("Open {name}"), { name: items.botName }),
          click: items.open,
        },
        { label: m(msg("Hide pet")), click: items.hide },
      ]).popup({ window });
    },
  });

  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: PET_SET_SIGNAL_CHANNEL,
      payload: Schema.NullOr(DesktopPetSignalSchema),
      result: Schema.Void,
      handler: Effect.fn("desktop.ipc.setPetSignal")(function* (signal) {
        // Only the main window gets this far; the app IPC refuses every other sender.
        const main = yield* electronWindow.main;
        pet.setSignal(signal, Option.getOrNull(main));
      }),
    }),
  );

  const onAction = (event: Electron.IpcMainEvent, action: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    pet.handleAction(event.sender.id, action);
  };
  Electron.ipcMain.on(PET_ACTION_CHANNEL, onAction);
  // The pet fetches its model like the main window does, with the local bearer token.
  Electron.ipcMain.handle(PET_GET_AUTH_CHANNEL, async (event) => {
    if (event.sender.id !== pet.webContentsId || event.senderFrame !== event.sender.mainFrame) {
      return null;
    }
    return runPromise(localAuth.getBearerToken.pipe(Effect.orElseSucceed(() => null)));
  });
  const refit = () => pet.refitToDisplays();
  Electron.screen.on("display-removed", refit);
  Electron.screen.on("display-metrics-changed", refit);

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      Electron.ipcMain.removeListener(PET_ACTION_CHANNEL, onAction);
      Electron.ipcMain.removeHandler(PET_GET_AUTH_CHANNEL);
      Electron.screen.removeListener("display-removed", refit);
      Electron.screen.removeListener("display-metrics-changed", refit);
      pet.dispose();
    }),
  );
});
