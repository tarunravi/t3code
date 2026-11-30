import type { DesktopPetBridge, DesktopPetPageState } from "@t3tools/contracts";
import { contextBridge, ipcRenderer } from "electron";

import { PET_ACTION_CHANNEL, PET_GET_AUTH_CHANNEL, PET_STATE_CHANNEL } from "./ipc/channels.ts";

const send = (action: { readonly type: string; readonly value?: boolean }) =>
  ipcRenderer.send(PET_ACTION_CHANNEL, action);

const bridge: DesktopPetBridge = {
  onState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as DesktopPetPageState);
    };
    ipcRenderer.on(PET_STATE_CHANNEL, handler);
    return () => ipcRenderer.removeListener(PET_STATE_CHANNEL, handler);
  },
  ready: () => send({ type: "ready" }),
  setInteractive: (interactive) => send({ type: "interactive", value: interactive }),
  dragStart: () => send({ type: "drag-start" }),
  dragMove: () => send({ type: "drag-move" }),
  dragEnd: () => send({ type: "drag-end" }),
  open: () => send({ type: "open" }),
  menu: () => send({ type: "menu" }),
  getAssetAuth: async () => {
    const token: unknown = await ipcRenderer.invoke(PET_GET_AUTH_CHANNEL);
    return typeof token === "string" ? token : null;
  },
};

contextBridge.exposeInMainWorld("petBridge", bridge);
