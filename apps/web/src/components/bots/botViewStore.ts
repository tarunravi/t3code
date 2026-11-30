import { useSyncExternalStore } from "react";

/**
 * The bot view's own UI state, kept in localStorage: which bot the sidebar
 * shows threads for (null shows every thread), and whether a bot's thread opens
 * voice first (avatar, no chat) or with the chat.
 */
const SELECTED_KEY = "t3code:bot-view-selected";
const VOICE_KEY = "t3code:bot-view-voice";

interface BotViewState {
  readonly selectedBotId: string | null;
  readonly voiceMode: boolean;
}

function read(): BotViewState {
  if (typeof localStorage === "undefined") return { selectedBotId: null, voiceMode: false };
  return {
    selectedBotId: localStorage.getItem(SELECTED_KEY) || null,
    voiceMode: localStorage.getItem(VOICE_KEY) === "1",
  };
}

let state: BotViewState = read();
const listeners = new Set<() => void>();

function set(next: BotViewState) {
  state = next;
  if (typeof localStorage !== "undefined") {
    if (next.selectedBotId === null) localStorage.removeItem(SELECTED_KEY);
    else localStorage.setItem(SELECTED_KEY, next.selectedBotId);
    localStorage.setItem(VOICE_KEY, next.voiceMode ? "1" : "0");
  }
  for (const listener of listeners) listener();
}

export function selectBot(botId: string | null) {
  set({ ...state, selectedBotId: botId });
}

export function setVoiceMode(voiceMode: boolean) {
  set({ ...state, voiceMode });
}

export function useBotView(): BotViewState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}
