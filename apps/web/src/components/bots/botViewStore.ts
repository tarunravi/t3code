import { useSyncExternalStore } from "react";

/**
 * The bot view's own UI state, kept in localStorage: whether a bot's thread
 * opens voice first (avatar, no chat) or with the chat, and whether voice mode
 * reads replies aloud.
 */
const VOICE_KEY = "t3code:bot-view-voice";
const SPEAK_KEY = "t3code:bot-view-speak";

interface BotViewState {
  readonly voiceMode: boolean;
  readonly speakReplies: boolean;
}

function read(): BotViewState {
  if (typeof localStorage === "undefined") {
    return { voiceMode: false, speakReplies: true };
  }
  return {
    voiceMode: localStorage.getItem(VOICE_KEY) === "1",
    speakReplies: localStorage.getItem(SPEAK_KEY) !== "0",
  };
}

let state: BotViewState = read();
const listeners = new Set<() => void>();

function set(next: BotViewState) {
  state = next;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(VOICE_KEY, next.voiceMode ? "1" : "0");
    localStorage.setItem(SPEAK_KEY, next.speakReplies ? "1" : "0");
  }
  for (const listener of listeners) listener();
}

export function setVoiceMode(voiceMode: boolean) {
  set({ ...state, voiceMode });
}

export function setSpeakReplies(speakReplies: boolean) {
  set({ ...state, speakReplies });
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
